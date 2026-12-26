import type {FastifyRequest,FastifyReply} from 'fastify';
import type {Database} from '../database.ts';
import type {BlobStore} from '../storage/blobs.ts';
import {DocumentService} from '../documents.ts';
import {AccessService} from '../access.ts';
import {sessionCookie} from '../auth/routes.ts';
import {authenticateSession,validCsrf,type SessionIdentity} from '../auth/sessions.ts';
import {DocumentError} from '../document-errors.ts';

type Authorization=(user:SessionIdentity,request:FastifyRequest,mutation:boolean)=>void|Promise<unknown>;
type Failure=(error:unknown,request:FastifyRequest,reply:FastifyReply)=>unknown;
/** Enforce security before Fastify parses/validates operation inputs, then recheck in the handler. */
export function providerRoutePolicy(db:Database,publicUrl:string,fail:Failure,authorize:Authorization){
 const origin=new URL(publicUrl).origin;
 async function actor(request:FastifyRequest,mutation=false):Promise<SessionIdentity>{
  const user=(await authenticateSession(db,sessionCookie(request)));
  if(!user)throw new DocumentError('SESSION_REQUIRED');
  const csrf=request.headers['x-csrf-token'];
  if(mutation&&(request.headers.origin!==origin||typeof csrf!=='string'||!validCsrf(user,csrf)))throw new DocumentError('CSRF_REJECTED');
  (await authorize(user,request,mutation));
  return user;
 }
 return {actor,guard:(mutation=false)=>async(request:FastifyRequest,reply:FastifyReply)=>{
  try{(await actor(request,mutation));}catch(error){return fail(error,request,reply);}
 }};
}
/** Match delivery/sync visibility exactly, including unpublished and cutover-hidden documents. */
export function providerDocumentAuthorization(db:Database,store:BlobStore):Authorization{
 const docs=new DocumentService(db,store),access=new AccessService(db);
 return async (user,request,mutation)=>{
  const id=(request.params as {id:string}).id;
  if(!(await docs.processingStatus(user.userId,id)))throw new DocumentError('NOT_FOUND');
  if(mutation&&!(await access.allows(user.userId,id,'write')))throw new DocumentError('ACCESS_DENIED');
 };
}
export const providerGigaAuthorization:Authorization=(user)=>{if(user.adminRole!=='giga')throw new DocumentError('ACCESS_DENIED');};
/** Job handles are actor-scoped even for two administrators. Leave malformed handles to operation validation. */
export function providerJobAuthorization(db:Database,table:'provider_google_discovery_jobs'|'provider_google_imports'):Authorization{
 return async (user,request,mutation)=>{
  (await providerGigaAuthorization(user,request,mutation));
  const id=(request.params as {id?:string}).id;
  if(typeof id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))return;
  const row=(await db.prepare(`SELECT actor_id FROM ${table} WHERE job_id=?`).get(id)) as {actor_id:string}|undefined;
  if(!row||row.actor_id!==user.userId)throw new DocumentError('NOT_FOUND');
 };
}
export function providerInputs(request:FastifyRequest,options:{queries?:string[];empty?:boolean;json?:boolean}={}){
 if(Object.keys(request.query as object).some(key=>!(options.queries??[]).includes(key)))throw new DocumentError('INVALID_REQUEST');
 if(options.empty&&(request.body!==undefined||request.headers['transfer-encoding']!==undefined||request.headers['content-length']!==undefined&&request.headers['content-length']!=='0'))throw new DocumentError('INVALID_REQUEST');
 if(options.json&&request.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')throw new DocumentError('INVALID_REQUEST');
}
