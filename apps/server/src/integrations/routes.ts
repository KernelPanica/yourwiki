import type {FastifyInstance, FastifyRequest, FastifyReply} from 'fastify';
import type {Database} from '../database.ts';
import {YourspaceOidc, YourspaceError, type YourspaceLoginOptions} from '../auth/yourspace-oidc.ts';
import {errorEnvelope} from '../errors.ts';
import {WikiApiKeys} from '../auth/api-keys.ts';
import {LinkedDocuments} from './documents.ts';

const externalPrefix = '/api/integrations/documents';
const internalPrefix = '/api/internal/integrations/documents';
type ExternalOperation = 'wiki:documents:metadata' | 'wiki:documents:resolve';

function confirmed(issuer: string, value: Record<string, unknown>, operation?: ExternalOperation): value is Record<string, unknown> & {sub: string} {
  const subject = value.sub;
  if (value.active !== true || value.iss !== issuer || value.aud !== 'yourwiki' ||
      value.token_type !== 'Bearer' || typeof value.exp !== 'number' ||
      !Number.isSafeInteger(value.exp) || value.exp <= Math.floor(Date.now() / 1000) ||
      typeof subject !== 'string' || subject.length < 1 || subject.length > 128 ||
      /[\x00-\x20\x7f]/.test(subject)) return false;
  return operation
    ? value.operation === operation
    : value.client_id === 'yourtask' && value.scope === 'wiki:documents';
}

/** Each route accepts its own YourSpace token class. Browser sessions stay on regular Wiki routes. */
export function registerLinkedDocuments(app: FastifyInstance, db: Database, publicUrl: string, config?: YourspaceLoginOptions, ownerStatus?: (id:string)=>Promise<boolean>) {
  const keys = new WikiApiKeys(db);
  const documents = new LinkedDocuments(db, publicUrl);
  const oidc = config && (config.integrationBearer || config.integrationExternalBearer)
    ? new YourspaceOidc(config, 1000)
    : undefined;
  const localIdentity = db.prepare(`SELECT u.id,u.admin_role FROM yourspace_identities i JOIN users u ON u.id=i.user_id
    WHERE i.issuer=? AND i.subject=? AND u.active=1 AND u.trashed_at IS NULL AND u.purged_at IS NULL`);
  async function actor(request: FastifyRequest, reply: FastifyReply, operation?: ExternalOperation) {
    const reject = (needMfa=false) => {
      const challenge=needMfa?'Bearer error="insufficient_user_authentication", acr_values="mfa"':'Bearer';
      reply.code(401).header('www-authenticate', challenge).send(errorEnvelope('SESSION_REQUIRED', request.id));
      return undefined;
    };
    const external = operation !== undefined;
    const localToken = external ? /^Bearer (ywiki_[A-Za-z0-9_-]{43})$/i.exec(request.headers.authorization ?? '')?.[1] : undefined;
    if(localToken){
      const verified=await keys.verify(localToken,operation);
      if(!verified.active)return reject();
      if(ownerStatus){
        try{if(!(await ownerStatus(verified.key.ownerId)))return reject();}
        catch{reply.code(503).send(errorEnvelope('IDENTITY_UNAVAILABLE',request.id));return undefined;}
      }
      const current=await keys.verify(localToken,operation);
      return current.active?{userId:current.key.ownerId,mfa:false}:reject();
    }
    const enabled = external ? config?.integrationExternalBearer : config?.integrationBearer;
    const token = (external ? /^Bearer (yse_[A-Za-z0-9_-]{43})$/ : /^Bearer ([A-Za-z0-9_-]{43})$/).exec(request.headers.authorization ?? '')?.[1];
    if (!oidc || !enabled || !token) return reject();
    try {
      const result = await oidc.introspect(token, operation);
      if (!confirmed(oidc.issuer, result, operation)) return reject();
      const user = (await localIdentity.get(oidc.issuer, result.sub)) as {id: string; admin_role: string} | undefined;
      const mfa=!external&&result.acr==='mfa';
      if (!external && user && user.admin_role !== 'member' && !mfa) return reject(true);
      return {userId: user?.id ?? null,mfa};
    } catch (error) {
      if (!(error instanceof YourspaceError)) throw error;
      if (error.kind !== 'unavailable') return reject();
      reply.code(503).send(errorEnvelope('IDENTITY_UNAVAILABLE', request.id));
      return undefined;
    }
  }

  // Search is available only through the user's Task delegation, never via
  // a generic integration key or a caller-supplied identity.
  app.get<{Querystring:{q:string;after?:string;parent?:string;resources?:'1'}}>(internalPrefix+'/search',{
    exposeHeadRoute:false,
    schema:{querystring:{type:'object',additionalProperties:false,required:['q'],properties:{
      q:{type:'string',maxLength:200},after:{type:'string',pattern:'^[A-Za-z0-9_-]{1,128}$'},
      resources:{type:'string',enum:['1']},parent:{type:'string',pattern:'^[A-Za-z0-9_-]{1,128}$'}
    }}},
  },async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const who=await actor(request,reply);
    if(who)return documents.search(who.userId,request.query.q,request.query.after,{
      resources:request.query.resources==='1',parent:request.query.parent??null,mfa:who.mfa
    });
  });
  app.get<{Params:{id:string}}>(internalPrefix+'/folders/:id',{
    exposeHeadRoute:false,
    schema:{params:{type:'object',required:['id'],properties:{id:{type:'string',pattern:'^[A-Za-z0-9_-]{1,128}$'}}}},
  },async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const who=await actor(request,reply);
    if(who)return documents.folder(who.userId,request.params.id,who.mfa);
  });
  for (const prefix of [internalPrefix, externalPrefix]) {
    const external = prefix === externalPrefix;
    app.get<{Querystring: {url: string}}>(prefix + '/resolve', {
      exposeHeadRoute: false,
      schema: {querystring: {type: 'object', additionalProperties: false, required: ['url'],
        properties: {url: {type: 'string', minLength: 1, maxLength: 4096}}}},
    }, async (request, reply) => {
      const who = await actor(request, reply, external ? 'wiki:documents:resolve' : undefined);
      if (who) return (await documents.resolve(who.userId, request.query.url, !external && !who.mfa));
    });
    app.get<{Params: {id: string}}>(prefix + '/:id', {
      exposeHeadRoute: false,
      schema: {params: {type: 'object', required: ['id'], properties: {id: {type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$'}}}},
    }, async (request, reply) => {
      const who = await actor(request, reply, external ? 'wiki:documents:metadata' : undefined);
      if (who) return (await documents.metadata(who.userId, request.params.id, !external && !who.mfa, !external));
    });
  }
}
