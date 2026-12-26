import {repositorySql} from '../repository-sql.ts';
import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {transaction,type Database} from '../database.ts';
import {errorEnvelope} from '../errors.ts';
import {authenticateSession,validCsrf,revokeSessionHash,sessionRecordIsLive} from './sessions.ts';
import {sessionCookie,sessionCookieHeader} from './routes.ts';

// A domain-separated public handle: neither the browser capability nor its stored hash.
const handle=(hash:string)=>createHash('sha256').update('yourwiki:session-list:'+hash).digest('hex');
type Row=import('./session-stores/types.ts').SessionRecord;
export function registerAccountSessions(app:FastifyInstance,db:Database,origin:string){
 app.get('/api/account/sessions',async (request,reply)=>{
  reply.header('cache-control','no-store');
  const actor=(await authenticateSession(db,sessionCookie(request)));
  if(!actor)return reply.code(401).send(errorEnvelope('SESSION_REQUIRED',request.id));
  const rows=(await db.prepare('SELECT token_hash,csrf_hash,user_id,auth_version,expires_at,device_label,signed_in_at FROM sessions WHERE user_id=? AND auth_version=(SELECT auth_version FROM users WHERE id=?) AND expires_at>? ORDER BY signed_in_at DESC NULLS LAST,token_hash').all(actor.userId,actor.userId,Date.now())) as (Row & {device_label:string|null;signed_in_at:number|null})[];
  return {items:rows.filter(sessionRecordIsLive).map(row=>({id:handle(row.token_hash),current:row.token_hash===actor.tokenHash,deviceLabel:row.device_label,signedInAt:row.signed_in_at,expiresAt:row.expires_at}))};
 });
 for(const scope of ['all','others','one'] as const)app.delete<{Params:{id?:string}}>('/api/account/sessions'+(scope==='others'?'/others':scope==='one'?'/:id':''),async (request,reply)=>{
  reply.header('cache-control','no-store');
  return (await transaction(db,async ()=>{
   // Recheck after acquiring the writer lock; revoked sessions cannot authorize changes.
   const actor=(await authenticateSession(db,sessionCookie(request)));
   if(!actor)return reply.code(401).send(errorEnvelope('SESSION_REQUIRED',request.id));
   const csrf=request.headers['x-csrf-token'];
   if(request.headers.origin!==origin||typeof csrf!=='string'||!validCsrf(actor,csrf))return reply.code(403).send(errorEnvelope('CSRF_REJECTED',request.id));
   const rows=(await db.prepare('SELECT token_hash,csrf_hash,user_id,auth_version,expires_at FROM sessions WHERE user_id=?').all(actor.userId)) as Row[];
   const selected=scope==='all'?rows:rows.filter(row=>scope==='others'?row.token_hash!==actor.tokenHash:handle(row.token_hash)===request.params.id);
   if(scope==='one'&&!selected.length)return reply.code(404).send(errorEnvelope('NOT_FOUND',request.id));
   for(const row of selected)(await revokeSessionHash(db,row.token_hash));
   const action=scope==='all'?'session.revoke-all':scope==='others'?'session.revoke-others':'session.revoke';
   (await db.prepare('INSERT INTO administration_audit(actor_id,action,target,created_at) VALUES(?,?,?,?)').run(actor.userId,action,actor.userId,Date.now()));
   if((await db.prepare(repositorySql(db,"SELECT 1 FROM sqlite_master WHERE type='table' AND name='security_log'","SELECT 1 FROM (SELECT tablename AS name,'table' AS type FROM pg_tables WHERE schemaname='public') AS sqlite_master WHERE type='table' AND name='security_log'")).get()))(await db.prepare('INSERT INTO security_log(created_at,action,actor_id,subject_id,details) VALUES(?,?,?,?,?)').run(Date.now(),action,actor.userId,actor.userId,JSON.stringify({revoked:selected.length})));
   const signedOut=selected.some(row=>row.token_hash===actor.tokenHash);
   if(signedOut)reply.header('set-cookie',sessionCookieHeader(origin,'',0));
   return {revoked:selected.length,signedOut};
  }));
 });
}
