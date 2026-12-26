import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Database } from '../database.ts';
import { errorEnvelope } from '../errors.ts';
import { authenticateSession, csrfForToken, revokeSession, validCsrf } from './sessions.ts';
import {registerAccountSessions} from './account-sessions.ts';

import {registerLogout, sessionCookie} from './logout.ts';
export {sessionCookie, sessionCookieHeader} from './logout.ts';

export function registerAuth(app: FastifyInstance, db: Database, publicUrl: string, features: {yourspace?:string;providerStorage?:boolean;providerBackups?:boolean;googleConnect?:boolean;googleDiscovery?:boolean;googleImport?:boolean;googleTrash?:boolean;googleIdentity?:boolean;googleLifecycle?:boolean} = {}): void {
  const url = new URL(publicUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Public URL must be an HTTP(S) origin');
  const origin = url.origin;
  const sameOrigin = (request: FastifyRequest) => request.headers.origin === origin;
  registerAccountSessions(app,db,origin);

  if(!features.yourspace)app.get('/api/auth/options',async()=>({mode:'yourspace',available:false}));

  for(const operation of ['visit','outcome'] as const)app.post('/api/account/onboarding/'+operation,{bodyLimit:1024},async (request,reply)=>{
    reply.header('cache-control','no-store');
    const actor=(await authenticateSession(db,sessionCookie(request))),csrf=request.headers['x-csrf-token'];
    if(!actor)return reply.code(401).send(errorEnvelope('SESSION_REQUIRED',request.id));
    if(!sameOrigin(request)||typeof csrf!=='string'||!validCsrf(actor,csrf))return reply.code(403).send(errorEnvelope('CSRF_REJECTED',request.id));
    if(operation==='visit'){
      const claimed=(await db.prepare('INSERT INTO user_product_tours(user_id,first_visited_at) VALUES(?,?) ON CONFLICT(user_id) DO NOTHING RETURNING user_id').get(actor.userId,Date.now()));
      return {showTour:!!claimed};
    }
    const outcome=(request.body as {outcome?:unknown}|null)?.outcome;
    if(outcome!=='skipped'&&outcome!=='completed')return reply.code(400).send(errorEnvelope('INVALID_REQUEST',request.id));
    (await db.prepare('UPDATE user_product_tours SET outcome=?,finished_at=? WHERE user_id=?').run(outcome,Date.now(),actor.userId));
    return {ok:true};
  });

  const processNotes = async () => (await db.prepare('SELECT topic,ru,en,link FROM onboarding_process ORDER BY topic').all());
  app.put<{Body:{topic:string;ru:string;en:string;link:string}}>('/api/admin/onboarding/process',{
    bodyLimit:8192,
    schema:{body:{type:'object',additionalProperties:false,required:['topic','ru','en','link'],properties:{
      topic:{enum:['document','denied','permissions','trash']},
      ru:{type:'string',maxLength:500},en:{type:'string',maxLength:500},link:{type:'string',maxLength:1024},
    }}},
  },async (request,reply)=>{
    const actor=(await authenticateSession(db,sessionCookie(request))),csrf=request.headers['x-csrf-token'];
    if(!actor)return reply.code(401).send(errorEnvelope('SESSION_REQUIRED',request.id));
    if(actor.adminRole==='member')return reply.code(403).send(errorEnvelope('ACCESS_DENIED',request.id));
    if(!sameOrigin(request)||typeof csrf!=='string'||!validCsrf(actor,csrf))return reply.code(403).send(errorEnvelope('CSRF_REJECTED',request.id));
    const {topic}=request.body,ru=request.body.ru.trim(),en=request.body.en.trim(),link=request.body.link.trim();
    if(!ru&&!en&&!link)(await db.prepare('DELETE FROM onboarding_process WHERE topic=?').run(topic));
    else {
      let target:URL|undefined;
      try{target=new URL(link,origin);}catch{/* Invalid links are rejected below. */}
      if(!ru||!en||!target||target.origin!==origin||target.protocol!==url.protocol||target.username||target.password||!/^\/documents\/[^/]+$/.test(target.pathname))
        return reply.code(400).send(errorEnvelope('INVALID_REQUEST',request.id));
      (await db.prepare('INSERT INTO onboarding_process(topic,ru,en,link) VALUES(?,?,?,?) ON CONFLICT(topic) DO UPDATE SET ru=excluded.ru,en=excluded.en,link=excluded.link')
        .run(topic,ru,en,target.pathname+target.search+target.hash));
    }
    return (await processNotes());
  });

  app.get('/api/account', async (request, reply) => {
    const token = sessionCookie(request), session = (await authenticateSession(db, token));
    if (!session) return reply.code(401).send(errorEnvelope('SESSION_REQUIRED', request.id));
    const groups = (await db.prepare('SELECT g.id,g.name FROM groups g JOIN memberships m ON m.group_id=g.id WHERE m.user_id=? ORDER BY g.id').all(session.userId));
    const visibleFeatures={...(features.yourspace?{yourspace:true}:{}),...(features.googleIdentity?{googleIdentity:true}:{}),...(session.adminRole==='giga'?{...(features.providerStorage?{providerStorage:true}:{}),...(features.providerBackups?{providerBackups:true}:{}),...(features.googleLifecycle?{googleLifecycle:true}:{}),...(features.googleConnect?{googleConnect:true}:{}),...(features.googleDiscovery?{googleDiscovery:true}:{}),...(features.googleImport?{googleImport:true}:{})}:{}),...(['giga','simple'].includes(session.adminRole)&&features.googleTrash?{googleTrash:true}:{})};
    const identity=features.yourspace?(await db.prepare('SELECT subject FROM yourspace_sessions WHERE token_hash=?').get(session.tokenHash)) as {subject:string}|undefined:undefined;
    const linkedIdentity=features.yourspace?(await db.prepare('SELECT subject FROM yourspace_identities WHERE user_id=? AND issuer=?').get(session.userId,features.yourspace)) as {subject:string}|undefined:undefined;
    return { onboardingProcess:(await processNotes()), ...(identity?{yourspace:{issuer:features.yourspace!,profileUrl:features.yourspace!+'/people/'+encodeURIComponent(identity.subject)}}:{}),user: { id: session.userId, ...(linkedIdentity?{yourspaceSubject:linkedIdentity.subject}:{}), username: session.username, displayName: session.displayName, adminRole: session.adminRole, groups }, csrf: csrfForToken(token), ...(Object.keys(visibleFeatures).length?{features:visibleFeatures}:{}) };
  });

  registerLogout(app, origin, {
    authenticate: async token => (await authenticateSession(db, token)),
    revoke: async token => (await revokeSession(db, token)),
  });
}
