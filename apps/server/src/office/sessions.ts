import {documentSourceVisible} from '../document-visibility.ts';
import {googleLifecyclePending} from '../providers/google-lifecycle-guard.ts';
import {randomUUID,randomBytes} from 'node:crypto';
import {hasIncomingSourceConflict} from '../providers/source-conflict.ts';
import {AccessService} from '../access.ts';
import {authenticateSession,authenticateSessionHash,pruneSessionReferences,tokenHash} from '../auth/sessions.ts';
import {transaction,type Database} from '../database.ts';
import {officeFormats} from './formats.ts';
import {OfficeError} from './errors.ts';
export {OfficeError} from './errors.ts';
export type OfficeSession={id:string;document_id:string;base_revision:number;base_digest:string;expires_at:number;superseded:number;lock_value:string;lock_expires_at:number;pending_operation_id:string|null;error_code:string|null};
const lease=30*60_000,tokenLifetime=8*3600_000;
export class OfficeSessions {
 private db:Database;private access:AccessService;private clock:()=>number;
 constructor(db:Database,options:{clock?:()=>number}={}){this.db=db;this.access=new AccessService(db);this.clock=options.clock??Date.now;}
 private async row(id:string){return (await this.db.prepare('SELECT * FROM office_sessions WHERE id=?').get(id)) as OfficeSession|undefined;}
 private async original(documentId:string){return (await this.db.prepare('SELECT d.local_revision,d.published_revision,d.format,v.digest FROM documents d JOIN document_versions v ON v.document_id=d.id AND v.revision=d.local_revision WHERE d.id=?').get(documentId)) as {local_revision:number;published_revision:number|null;format:string;digest:string}|undefined;}
 private async refresh(row:OfficeSession){
  const current=(await this.original(row.document_id));
  if(!row.superseded&&(!current||current.local_revision!==row.base_revision||current.digest!==row.base_digest||(await hasIncomingSourceConflict(this.db,row.document_id)))){
   (await this.db.prepare("UPDATE office_sessions SET superseded=1,error_code='CONFLICT' WHERE id=?").run(row.id));row=(await this.row(row.id))!;
  }
  return row;
 }
 async open(browserToken:string,documentId:string,writable=true){
  return (await transaction(this.db,async ()=>{
   const now=this.clock(),actor=(await authenticateSession(this.db,browserToken,now));
   if(!actor)throw new OfficeError('SESSION_REQUIRED');
   const original=(await this.original(documentId));
   if(!original||!(await this.access.allows(actor.userId,documentId,'read'))||!(await documentSourceVisible(this.db,actor.userId,documentId,original.published_revision)))throw new OfficeError('NOT_FOUND');
   if(!(await this.access.allowsSourceDelivery(actor.userId,documentId)))throw new OfficeError('ACCESS_DENIED');
   if(!officeFormats.has(original.format))throw new OfficeError('UNSUPPORTED_OFFICE_FORMAT');
   if((await googleLifecyclePending(this.db,documentId))||(await hasIncomingSourceConflict(this.db,documentId)))throw new OfficeError('CONFLICT');
   let row=(await this.db.prepare('SELECT * FROM office_sessions WHERE document_id=? AND superseded=0').get(documentId)) as OfficeSession|undefined;
   if(row)row=(await this.refresh(row));
   if(row&&!row.superseded&&row.expires_at<=now&&!row.pending_operation_id){(await this.db.prepare('UPDATE office_sessions SET superseded=1 WHERE id=?').run(row.id));row=undefined;}
   if(row&&!row.superseded&&row.expires_at<=now&&row.pending_operation_id)(await this.db.prepare('DELETE FROM office_tokens WHERE office_session_id=?').run(row.id));
   if(!row||row.superseded){
    const id=randomUUID();(await this.db.prepare('INSERT INTO office_sessions(id,document_id,base_revision,base_digest,expires_at,created_at) VALUES(?,?,?,?,?,?)').run(id,documentId,original.local_revision,original.digest,now+lease,now));row=(await this.row(id))!;
   }
   const parents=(await this.db.prepare('SELECT DISTINCT browser_session_hash FROM office_tokens LIMIT 256').all()) as {browser_session_hash:string}[];
   (await pruneSessionReferences(this.db,parents.map(row=>row.browser_session_hash),now));
   (await this.db.prepare('DELETE FROM office_tokens WHERE expires_at<=? OR NOT EXISTS(SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=office_tokens.browser_session_hash AND s.user_id=office_tokens.user_id AND s.expires_at>? AND s.auth_version=u.auth_version AND u.active=1)').run(now,now));
   const tokens=(await this.db.prepare('SELECT COUNT(*) AS total,COALESCE(SUM(CASE WHEN browser_session_hash=? THEN 1 ELSE 0 END),0) AS own FROM office_tokens WHERE expires_at>?').get(actor.tokenHash,now)) as {total:number;own:number};
   if(tokens.total>=4096||tokens.own>=64)throw new OfficeError('OFFICE_LIMIT');
   const token=randomBytes(32).toString('base64url'),expiresAt=Math.min(now+tokenLifetime,actor.expiresAt),write=writable===true&&!(((await this.db.prepare('SELECT fingerprint FROM provider_source_bindings WHERE document_id=?').get(documentId)) as {fingerprint:string}|undefined)?.fingerprint.startsWith('["rclone-drive-native-v1",'))&&(await this.access.allows(actor.userId,documentId,'write'));
   (await this.db.prepare('INSERT INTO office_tokens(token_hash,office_session_id,user_id,browser_session_hash,writable,expires_at) VALUES(?,?,?,?,?,?)').run(tokenHash(token),row.id,actor.userId,actor.tokenHash,Number(write),expiresAt));
   (await this.db.prepare('UPDATE office_sessions SET expires_at=? WHERE id=?').run(now+lease,row.id));
   return {sessionId:row.id,token,expiresAt,write};
  }));
 }
 private async capability(sessionId:string,token:string,now:number,parent:string|null=null){
  const row=(await this.db.prepare(`SELECT t.user_id,t.writable,t.browser_session_hash FROM office_tokens t JOIN sessions s ON s.token_hash=t.browser_session_hash AND s.user_id=t.user_id JOIN users u ON u.id=t.user_id
    WHERE t.token_hash=? AND t.office_session_id=? AND t.expires_at>? AND s.expires_at>? AND s.auth_version=u.auth_version AND u.active=1 AND (CAST(? AS TEXT) IS NULL OR t.browser_session_hash=?)
    AND NOT EXISTS(SELECT 1 FROM office_openings o WHERE o.capability_hash=t.token_hash AND o.office_session_id=t.office_session_id AND o.browser_session_hash=t.browser_session_hash
     AND (o.state='cancelled' OR (o.state='ready' AND o.claimed_at IS NULL AND o.handoff_deadline<=?)))`).get(tokenHash(token),sessionId,now,now,parent,parent,now)) as {user_id:string;writable:number;browser_session_hash:string}|undefined;
  return row&&(await authenticateSessionHash(this.db,row.browser_session_hash,now))?row:undefined;
 }
 async authorize(sessionId:string,token:string){
  return (await transaction(this.db,async ()=>{
   const now=this.clock();if(typeof token!=='string'||!(/^[A-Za-z0-9_-]{43}$/).test(token))throw new OfficeError('INVALID_OFFICE_TOKEN');
   const capability=(await this.capability(sessionId,token,now));
   if(!capability)throw new OfficeError('INVALID_OFFICE_TOKEN');
   let row=(await this.row(sessionId));if(!row)throw new OfficeError('INVALID_OFFICE_TOKEN');
   if(row.expires_at<=now)throw new OfficeError('OFFICE_EXPIRED');
   if(!(await this.access.allows(capability.user_id,row.document_id,'read'))||!(await this.access.allowsSourceDelivery(capability.user_id,row.document_id)))throw new OfficeError('ACCESS_DENIED');
   row=(await this.refresh(row));(await this.db.prepare('UPDATE office_sessions SET expires_at=? WHERE id=?').run(now+lease,row.id));row.expires_at=now+lease;
   return {session:row,userId:capability.user_id,write:capability.writable===1&&(await this.access.allows(capability.user_id,row.document_id,'write')),export:true};
  }));
 }
 async status(browserToken:string,sessionId:string,token?:string){
  return (await transaction(this.db,async ()=>{
   const now=this.clock(),actor=(await authenticateSession(this.db,browserToken,now));if(!actor)throw new OfficeError('SESSION_REQUIRED');
   let row=(await this.row(sessionId));if(!row||!(await this.access.allows(actor.userId,row.document_id,'read')))throw new OfficeError('NOT_FOUND');
   if(token!==undefined&&(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token)))throw new OfficeError('INVALID_OFFICE_TOKEN');
   const scoped=token===undefined?undefined:(await this.capability(sessionId,token,now,actor.tokenHash)),ownExpired=token!==undefined&&!scoped;row=(await this.refresh(row));const expired=row.expires_at<=now||ownExpired;
   if(!expired)(await this.db.prepare('UPDATE office_sessions SET expires_at=? WHERE id=?').run(now+lease,row.id));
   const canExport=(await this.access.allowsSourceDelivery(actor.userId,row.document_id));
   const pending=row.pending_operation_id?(await this.db.prepare('SELECT author_id FROM save_operations WHERE id=? AND document_id=? AND office_session_id=?').get(row.pending_operation_id,row.document_id,row.id)) as {author_id:string}|undefined:undefined;
   return {sessionId:row.id,documentId:row.document_id,expired,changed:row.superseded===1,errorCode:row.error_code??(ownExpired?'OFFICE_EXPIRED':null),
    write:canExport&&!expired&&!row.superseded&&(token===undefined||scoped?.writable===1)&&(await this.access.allows(actor.userId,row.document_id,'write')),export:canExport,
    recovery:canExport&&!!pending&&(pending.author_id===actor.userId||actor.adminRole==='giga')};
  }));
 }
 async release(browserToken:string,sessionId:string,token:string){
  return (await transaction(this.db,async ()=>{
   const now=this.clock(),actor=(await authenticateSession(this.db,browserToken,now));if(!actor)throw new OfficeError('SESSION_REQUIRED');
   if(typeof token!=='string'||!(/^[A-Za-z0-9_-]{43}$/).test(token))throw new OfficeError('INVALID_OFFICE_TOKEN');
   const removed=(await this.db.prepare('DELETE FROM office_tokens WHERE token_hash=? AND office_session_id=? AND browser_session_hash=? AND user_id=?').run(tokenHash(token),sessionId,actor.tokenHash,actor.userId));
   if(!removed.changes)throw new OfficeError('NOT_FOUND');
   (await this.retireUnused(sessionId,now));
  }));
 }
 private async retireUnused(sessionId:string,now:number){
  const parents=(await this.db.prepare('SELECT DISTINCT s.token_hash FROM office_tokens t JOIN sessions s ON s.token_hash=t.browser_session_hash JOIN users u ON u.id=t.user_id WHERE t.office_session_id=? AND t.expires_at>? AND s.expires_at>? AND s.user_id=t.user_id AND u.auth_version=s.auth_version AND u.active=1').all(sessionId,now,now)) as {token_hash:string}[];
  const remaining=(await (async()=>{const out=[];for(const [i,v] of parents.entries()){const yes=await (async row=>!!(await authenticateSessionHash(this.db,row.token_hash,now)))(v);if(yes)return true;}return false;})());
  if(!remaining)(await this.db.prepare("UPDATE office_sessions SET expires_at=?,lock_value='',lock_expires_at=0 WHERE id=? AND pending_operation_id IS NULL").run(now,sessionId));
 }
 /** Possession authorizes only revoking this opaque capability; no document access or save. */
 async revokeCapability(sessionId:string,token:string){
  if(typeof sessionId!=='string'||!/^[-A-Za-z0-9_]{1,128}$/.test(sessionId)||typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))throw new OfficeError('INVALID_OFFICE_TOKEN');
  (await transaction(this.db,async ()=>{
   const removed=(await this.db.prepare('DELETE FROM office_tokens WHERE token_hash=? AND office_session_id=?').run(tokenHash(token),sessionId));
   if(removed.changes)(await this.retireUnused(sessionId,this.clock()));
  }));
 }

 /** Internal opening receipt: revoke only its exact token and issuing browser binding. */
 async revokeOpening(sessionId:string,capabilityHash:string,parentHash:string){
  (await transaction(this.db,async ()=>{
   const removed=(await this.db.prepare('DELETE FROM office_tokens WHERE token_hash=? AND office_session_id=? AND browser_session_hash=?').run(capabilityHash,sessionId,parentHash));
   if(removed.changes)(await this.retireUnused(sessionId,this.clock()));
  }));
 }

 async lock(sessionId:string,token:string,operation:string,value='',old?:string):Promise<{status:number;lock?:string}>{
  const result=(await transaction(this.db,async ()=>{
   const actor=(await this.authorize(sessionId,token)),row=actor.session;
   if(!actor.write)throw new OfficeError('ACCESS_DENIED');if(row.superseded)return new OfficeError('CONFLICT');
   const now=this.clock(),current=row.lock_expires_at>now?row.lock_value:'';
   if(operation==='GET_LOCK')return {status:200,lock:current};
   if(!['LOCK','UNLOCK','REFRESH_LOCK'].includes(operation))throw new OfficeError('UNSUPPORTED_OFFICE_OPERATION');
   if(!value||value.length>1024||/[^\x20-\x7e]/.test(value)||(old!==undefined&&(!old||old.length>1024||/[^\x20-\x7e]/.test(old))))throw new OfficeError('INVALID_OFFICE_LOCK');
   const mismatch=operation==='LOCK'?(old!==undefined?(!current||current!==old):(!!current&&current!==value)):(!current||current!==value);
   if(mismatch)return {status:409,lock:current};
   (await this.db.prepare('UPDATE office_sessions SET lock_value=?,lock_expires_at=? WHERE id=?').run(operation==='UNLOCK'?'':value,now+lease,row.id));
   return {status:200};
  }));
  if(result instanceof OfficeError)throw result;return result;
 }
}
