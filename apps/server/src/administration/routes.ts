import {repositorySql} from '../repository-sql.ts';
import {DatabaseBusyError,withDatabaseRetry} from '../database-contention.ts';
import {UserPurge} from './user-purge.ts';
import {FolderMoves} from './folder-move.ts';
import {ensureGoogleDocumentTrash} from '../providers/google-trash-jobs.ts';
import {GoogleFolderTrashRequests} from '../providers/google-folder-trash.ts';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {Administration,object,text} from './service.ts';
import type {Database} from '../database.ts';
import {DocumentError} from '../document-errors.ts';
import {sessionCookie} from '../auth/routes.ts';
import {authenticateSession,validCsrf} from '../auth/sessions.ts';
import {randomUUID} from 'node:crypto';
import type {GoogleTrashRequests} from '../providers/google-trash-jobs.ts';
import {errorEnvelope} from '../errors.ts';
export async function registerAdministration(app:FastifyInstance,db:Database,publicUrl:string,options:{fileDashboard?:boolean;googleTrash?:GoogleTrashRequests}={}){
 if(options.googleTrash)(await ensureGoogleDocumentTrash(db));
 const service=new Administration(db),origin=new URL(publicUrl).origin;
 function fail(error:unknown,request:FastifyRequest,reply:FastifyReply){if(!(error instanceof DocumentError))throw error;return reply.code(({SESSION_REQUIRED:401,ACCESS_DENIED:403,NOT_FOUND:404,INVALID_REQUEST:400,CONFLICT:409,LAST_GIGA:409,PARENT_TRASHED:409,RATE_LIMITED:429,REMOTE_TRASH_REQUIRED:409,PURGE_RETENTION_REQUIRED:409,TREE_TOO_LARGE:409,FOLDER_PROTECTED:409,INVALID_MOVE:400,DOCUMENT_BUSY:409,TRASH_PENDING:409,SOURCE_AMBIGUOUS:409,PROVIDER_CONFIG_CHANGED:409,TRASH_LIMIT:429} as Record<string,number>)[error.code]??500).send(errorEnvelope(error.code,request.id));}
 async function handle(request:FastifyRequest,reply:FastifyReply,mutation:boolean,action:(id:string)=>unknown,retryDatabase=false){
  const run=async ()=>{const actor=(await authenticateSession(db,sessionCookie(request)));if(!actor)return reply.code(401).send(errorEnvelope('SESSION_REQUIRED',request.id));if(mutation&&(request.headers.origin!==origin||typeof request.headers['x-csrf-token']!=='string'||!validCsrf(actor,request.headers['x-csrf-token'])))return reply.code(403).send(errorEnvelope('CSRF_REJECTED',request.id));return action(actor.userId);};
  try{return await (retryDatabase?(await withDatabaseRetry(db,run)):(await run()));}catch(error){
   if(error instanceof DatabaseBusyError)return reply.code(503).send(errorEnvelope('SERVER_BUSY',request.id));
   if(retryDatabase&&!(error instanceof DocumentError)){const code=error instanceof Error&&'code' in error&&typeof error.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)?error.code:'UNKNOWN';console.error(JSON.stringify({event:'administration.error',code,route:request.routeOptions.url,requestId:request.id}));}
   return fail(error,request,reply);
  }
 }
 const param=(r:FastifyRequest,key:string)=>text(object(r.params)[key]);
 app.get('/api/admin/overview',async (r,p)=>(await handle(r,p,false,async id=>(await service.overview(id)),true)));
 app.patch('/api/admin/users/:id',async (r,p)=>(await handle(r,p,true,async id=>(await service.updateUser(id,param(r,'id'),r.body,async ()=>{const current=(await authenticateSession(db,sessionCookie(r)));if(!current||current.userId!==id)throw new DocumentError('SESSION_REQUIRED');})),true)));
 app.put('/api/admin/users/:id/groups',async (r,p)=>(await handle(r,p,true,async id=>(await service.membership(id,param(r,'id'),r.body)),true)));
 app.get('/api/admin/groups/:id',async (r,p)=>(await handle(r,p,false,async id=>(await service.memberGroup(id,param(r,'id'))),true)));
 app.put('/api/admin/groups/:id/members',async (r,p)=>(await handle(r,p,true,async id=>(await service.saveGroupMembers(id,param(r,'id'),r.body)),true)));
 app.post('/api/admin/groups',async (r,p)=>(await handle(r,p,true,async id=>(await service.group(id,undefined,r.body)))));
 app.put('/api/admin/groups/:id',async (r,p)=>(await handle(r,p,true,async id=>(await service.group(id,param(r,'id'),r.body)))));

 app.put('/api/admin/site-settings',{bodyLimit:32768},async (r,p)=>(await handle(r,p,true,async id=>(await service.settings(id,r.body)))));
 app.get('/api/admin/resources/:id/acl',async (r,p)=>(await handle(r,p,false,async id=>(await service.readAcl(id,param(r,'id'))))));
 app.put('/api/admin/resources/:id/acl',{bodyLimit:262144},async (r,p)=>(await handle(r,p,true,async id=>(await service.acl(id,param(r,'id'),r.body)))));
 app.get('/api/library',async (r,p)=>(await handle(r,p,false,async id=>{const q=object(r.query);return (await service.library(id,q.parent===undefined?null:text(q.parent)));})));
 app.post('/api/documents/:id/move',{bodyLimit:4096},async (r,p)=>(await handle(r,p,true,async id=>(await new FolderMoves(db).move(id,param(r,'id'),r.body,'document')))));
 app.post('/api/folders/:id/move',{bodyLimit:4096},async (r,p)=>(await handle(r,p,true,async id=>(await new FolderMoves(db).move(id,param(r,'id'),r.body)))));
 app.post('/api/folders',async (r,p)=>(await handle(r,p,true,async id=>(await service.folder(id,r.body)))));
 app.get('/api/admin/trash/user-cleanup',async (r,p)=>(await handle(r,p,false,async id=>{(await service.actor(id,true));return (await new UserPurge(db).status());})));
 app.post('/api/admin/trash/user-cleanup/retry',{bodyLimit:4096},async (r,p)=>(await handle(r,p,true,async id=>{(await service.actor(id,true));const result=(await new UserPurge(db).retry());(await db.prepare("INSERT INTO administration_audit(actor_id,action,target,created_at) VALUES(?,'user.purge.retry','*',?)").run(id,Date.now()));return result;})));
 app.get('/api/admin/trash/cleanup',async (r,p)=>(await handle(r,p,false,async id=>(await service.purgeStatus(id)))));
 app.get('/api/admin/trash',async (r,p)=>(await handle(r,p,false,async id=>(await service.listTrash(id)))));
 app.get('/api/admin/trash/confirmation/:kind/:id',async (r,p)=>(await handle(r,p,false,async id=>(await service.confirmation(id,param(r,'kind'),param(r,'id'))))));
 app.post('/api/admin/trash/objects/:kind/:id',async (r,p)=>(await handle(r,p,true,async id=>{const kind=param(r,'kind'),target=param(r,'id');if(kind==='resource'&&options.googleTrash&&(await db.prepare('SELECT 1 FROM provider_google_folders WHERE resource_id=?').get(target))){const confirmation=(await service.confirmation(id,kind,target));if(object(r.body).confirmation!==confirmation.confirmation)throw new DocumentError('CONFLICT');const result=(await new GoogleFolderTrashRequests(db).request(id,target));p.code(202);return result;}if(kind==='resource'&&options.googleTrash&&(await db.prepare("SELECT 1 FROM provider_source_bindings b JOIN provider_connections c ON c.id=b.connection_id WHERE b.document_id=? AND c.provider='google'").get(target))){const confirmation=(await service.confirmation(id,kind,target));if(object(r.body).confirmation!==confirmation.confirmation)throw new DocumentError('CONFLICT');const result=(await options.googleTrash.request(id,target,{requestId:randomUUID(),trashed:true}));p.code(['confirmed','failed'].includes(result.state)?200:202);return result;}return (await service.trash(id,kind,target,r.body));})));
 app.post('/api/admin/trash/entries/:id/check',async (r,p)=>(await handle(r,p,true,async id=>{const entry=(await db.prepare(repositorySql(db,"SELECT object_id FROM local_trash WHERE id=? AND restored_at IS NULL AND purged_at IS NULL AND json_extract(details,'$.googleDocumentTrash')=1","SELECT object_id FROM local_trash WHERE id=? AND restored_at IS NULL AND purged_at IS NULL AND (json_extract(details,'$.googleDocumentTrash'))::bigint=1")).get(param(r,'id'))) as {object_id:string}|undefined;if(entry&&options.googleTrash){return (await options.googleTrash.checkEntry(id,entry.object_id));}return (await new GoogleFolderTrashRequests(db).check(id,param(r,'id')));})));
 app.post('/api/admin/trash/entries/:id/restore',async (r,p)=>(await handle(r,p,true,async id=>{const document=(await db.prepare(repositorySql(db,"SELECT object_id FROM local_trash WHERE id=? AND restored_at IS NULL AND purged_at IS NULL AND json_extract(details,'$.googleDocumentTrash')=1","SELECT object_id FROM local_trash WHERE id=? AND restored_at IS NULL AND purged_at IS NULL AND (json_extract(details,'$.googleDocumentTrash'))::bigint=1")).get(param(r,'id'))) as {object_id:string}|undefined;if(document&&options.googleTrash){const result=(await options.googleTrash.restoreEntry(id,document.object_id));p.code(result.state==='restored'?200:202);return result;}const entry=(await db.prepare(repositorySql(db,"SELECT object_id FROM local_trash WHERE id=? AND restored_at IS NULL AND purged_at IS NULL AND json_extract(details,'$.googleFolderTrash')=1","SELECT object_id FROM local_trash WHERE id=? AND restored_at IS NULL AND purged_at IS NULL AND (json_extract(details,'$.googleFolderTrash'))::bigint=1")).get(param(r,'id'))) as {object_id:string}|undefined;if(entry&&options.googleTrash){const result=(await new GoogleFolderTrashRequests(db).request(id,entry.object_id,false));p.code(202);return result;}return (await service.restore(id,param(r,'id')));})));
 app.post('/api/admin/trash/entries/:id/purge',async (r,p)=>(await handle(r,p,true,async id=>(await service.purge(id,param(r,'id'),r.body)))));
 app.get('/api/account/preferences',async (r,p)=>(await handle(r,p,false,async id=>(await service.preferences(id)))));
 app.put('/api/account/preferences',{bodyLimit:140000},async (r,p)=>(await handle(r,p,true,async id=>(await service.savePreferences(id,r.body)))));
 if(!options.fileDashboard)app.get('/api/dashboard',async (r,p)=>(await handle(r,p,false,async id=>(await service.readDashboard(id)))));
 if(!options.fileDashboard)app.put('/api/dashboard',{bodyLimit:1048576},async (r,p)=>(await handle(r,p,true,async id=>(await service.dashboard(id,r.body)))));
}
