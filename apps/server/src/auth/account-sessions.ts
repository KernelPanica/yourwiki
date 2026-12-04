import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {transaction,type Database} from '../database.ts';
import {errorEnvelope} from '../errors.ts';
import {authenticateSession,validCsrf} from './sessions.ts';
import {sessionCookie,sessionCookieHeader} from './routes.ts';

// A domain-separated public handle: neither the browser capability nor its stored hash.
const handle=(hash:string)=>createHash('sha256').update('yourwiki:session-list:'+hash).digest('hex');
type Row={token_hash:string;expires_at:number};
export function registerAccountSessions(app:FastifyInstance,db:Database,origin:string){
 app.get('/api/account/sessions',(request,reply)=>{
  reply.header('cache-control','no-store');
  const actor=authenticateSession(db,sessionCookie(request));
  if(!actor)return reply.code(401).send(errorEnvelope('SESSION_REQUIRED',request.id));
  const rows=db.prepare('SELECT token_hash,expires_at FROM sessions WHERE user_id=? AND auth_version=(SELECT auth_version FROM users WHERE id=?) AND expires_at>? ORDER BY expires_at DESC,token_hash').all(actor.userId,actor.userId,Date.now()) as Row[];
  return {items:rows.map(row=>({id:handle(row.token_hash),current:row.token_hash===actor.tokenHash,expiresAt:row.expires_at}))};
 });
 for(const all of [false,true])app.delete<{Params:{id?:string}}>(all?'/api/account/sessions':'/api/account/sessions/:id',(request,reply)=>{
  reply.header('cache-control','no-store');
  return transaction(db,()=>{
   // Recheck after acquiring the writer lock; revoked sessions cannot authorize changes.
   const actor=authenticateSession(db,sessionCookie(request));
   if(!actor)return reply.code(401).send(errorEnvelope('SESSION_REQUIRED',request.id));
   const csrf=request.headers['x-csrf-token'];
   if(request.headers.origin!==origin||typeof csrf!=='string'||!validCsrf(actor,csrf))return reply.code(403).send(errorEnvelope('CSRF_REJECTED',request.id));
   const rows=db.prepare('SELECT token_hash,expires_at FROM sessions WHERE user_id=?').all(actor.userId) as Row[];
   const selected=all?rows:rows.filter(row=>handle(row.token_hash)===request.params.id);
   if(!all&&!selected.length)return reply.code(404).send(errorEnvelope('NOT_FOUND',request.id));
   const remove=db.prepare('DELETE FROM sessions WHERE token_hash=? AND user_id=?');
   for(const row of selected)remove.run(row.token_hash,actor.userId);
   const action=all?'session.revoke-all':'session.revoke';
   db.prepare('INSERT INTO administration_audit(actor_id,action,target,created_at) VALUES(?,?,?,?)').run(actor.userId,action,actor.userId,Date.now());
   if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='security_log'").get())db.prepare('INSERT INTO security_log(created_at,action,actor_id,subject_id,details) VALUES(?,?,?,?,?)').run(Date.now(),action,actor.userId,actor.userId,JSON.stringify({revoked:selected.length}));
   const signedOut=selected.some(row=>row.token_hash===actor.tokenHash);
   if(signedOut)reply.header('set-cookie',sessionCookieHeader(origin,'',0));
   return {revoked:selected.length,signedOut};
  });
 });
}
