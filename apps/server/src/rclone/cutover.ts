import {createHash} from 'node:crypto';
import {transaction,type Database} from '../database.ts';
import type {BlobStore} from '../storage/blobs.ts';
import {DocumentService} from '../documents.ts';
import {ProviderError,type ProviderCheck} from '../providers/adapter.ts';
import {bindExistingSource} from '../providers/source-bindings.ts';
import {validateOfficeFile} from '../office/validation.ts';
import {rcloneFingerprint,rcloneNativeFormat,type RcloneClient,type RcloneEntry} from './client.ts';
import {RcloneDriveAdapter} from './adapter.ts';
import {NativeMigration} from './native-migration.ts';
import {officeOnly} from './cutover-policy.ts';

type Client=Pick<RcloneClient,'list'|'stat'|'upload'|'check'|'exportNative'|'runtime'>;
type Binding={document_id:string;reference:string;fingerprint:string;local_revision:number;confirmed_revision:number;format:string;trashed:number};
type Migration={document_id:string;original_reference:string;original_fingerprint:string;destination_reference:string|null;destination_fingerprint:string|null;committed_at:number|null;source_format?:string};
type Refresh={original_fingerprint:string;digest:string;size:number;md5:string;revision:number};
export type CutoverItem={originalId:string;documentId:string|null;title:string;status:'excluded'|'create'|'migrate'|'sync_required'|'refresh'|'pending'|'ready'|'target_changed'|'both_changed'|'missing_target'|'local_conflict';targetId?:string};
export type CutoverReport={connectionId:string;officeOnly:boolean;items:CutoverItem[];canActivate:boolean};
function connection(db:Database,id:string){
 const row=db.prepare(`SELECT m.*,g.actor_id,g.group_id,p.folder_id FROM rclone_drive_mounts m
 JOIN provider_connections c ON c.id=m.connection_id JOIN google_storage_mounts g ON g.connection_id=c.id
 JOIN provider_mounts p ON p.connection_id=c.id JOIN users u ON u.id=g.actor_id
 WHERE m.connection_id=? AND c.enabled=1 AND u.active=1 AND u.admin_role='giga'`).get(id) as {actor_id:string;group_id:string;folder_id:string|null}|undefined;
 if(!row)throw new ProviderError('PROVIDER_CONFIG_CHANGED');return row;
}
export function validateExclusions(entries:RcloneEntry[],migrations:Migration[],ids:readonly string[],verified:ReadonlySet<string>=new Set()):void {
 if(ids.length>100000||new Set(ids).size!==ids.length)throw new ProviderError('PROVIDER_INVALID_REFERENCE');
 const byId=new Map(entries.map(e=>[e.ID,e])),byOriginal=new Map(migrations.map(m=>[m.original_reference,m]));
 for(const id of ids){if(typeof id!=='string'||!/^[-\w]{1,256}$/.test(id))throw new ProviderError('PROVIDER_INVALID_REFERENCE');const e=byId.get(id);if(e?rcloneNativeFormat(e)!=='xlsx':byOriginal.get(id)?.source_format!=='xlsx'&&!verified.has(id))throw new ProviderError('PROVIDER_INVALID_REFERENCE');}
}
/** Read-only planning: the supplied catalogue must come from a fresh scoped rclone list. */
export function cutoverReport(db:Database,connectionId:string,entries:RcloneEntry[],exclude?:readonly string[]):CutoverReport {
 connection(db,connectionId);
 const migrations=db.prepare('SELECT m.*,d.format AS source_format FROM rclone_native_migrations m JOIN documents d ON d.id=m.document_id WHERE m.connection_id=?').all(connectionId) as Migration[];
 const stored=(db.prepare('SELECT original_reference FROM rclone_cutover_exclusions WHERE connection_id=?').all(connectionId) as {original_reference:string}[]).map(r=>r.original_reference);
 const ids=exclude??stored;
 validateExclusions(entries,migrations,ids,new Set(stored));
 const migrationById=new Map(migrations.map(m=>[m.original_reference,m]));
 const excluded=new Set(ids),byId=new Map(entries.map(e=>[e.ID,e])),bindings=db.prepare(`SELECT b.*,d.local_revision,d.format,r.trashed FROM provider_source_bindings b JOIN documents d ON d.id=b.document_id JOIN resources r ON r.id=d.id WHERE b.connection_id=?`).all(connectionId) as Binding[];
 const bindingById=new Map(bindings.map(b=>[b.reference,b]));
 const native=new Map(entries.filter(e=>rcloneNativeFormat(e)).map(e=>[e.ID,e]));
 for(const m of migrations)if(!native.has(m.original_reference))native.set(m.original_reference,{ID:m.original_reference,Name:m.original_reference} as RcloneEntry);
 for(const id of ids)if(!native.has(id))native.set(id,{ID:id,Name:id} as RcloneEntry);
 const items:CutoverItem[]=[];
 for(const [id,original] of native){
  const m=migrationById.get(id),b=bindingById.get(m?.destination_reference??id);
  const item:CutoverItem={originalId:id,documentId:b?.document_id??null,title:original.Name,status:'create',...(m?.destination_reference?{targetId:m.destination_reference}:{})};
  if(excluded.has(id))item.status='excluded';
  else if(!byId.has(id)&&!m?.committed_at)item.status='local_conflict';
  else if(!m?.committed_at){item.status=!b?'create':b.trashed||b.local_revision!==b.confirmed_revision?'local_conflict':b.fingerprint!==rcloneFingerprint(original)?'sync_required':'migrate';}
  else {
   const target=m.destination_reference?byId.get(m.destination_reference):undefined;
   const refresh=db.prepare('SELECT * FROM rclone_cutover_refreshes WHERE document_id=?').get(m.document_id) as Refresh|undefined;
   const receipt=refresh?db.prepare("SELECT receipt_fingerprint FROM provider_delivery_attempts WHERE document_id=? AND revision=? AND digest=? AND size=? AND state='confirmed' LIMIT 1").get(m.document_id,refresh.revision,refresh.digest,refresh.size) as {receipt_fingerprint:string}|undefined:undefined;
   if(!b||b.trashed)item.status='local_conflict';
   else if(!target||rcloneNativeFormat(target))item.status='missing_target';
   else if(b.local_revision!==b.confirmed_revision||refresh&&b.confirmed_revision<refresh.revision)item.status='pending';
   else if(refresh&&!receipt)item.status='both_changed';
   else {
    const changedOriginal=byId.has(id)&&rcloneFingerprint(original)!==(refresh?.original_fingerprint??m.original_fingerprint);
    const changedTarget=rcloneFingerprint(target)!==(receipt?.receipt_fingerprint??m.destination_fingerprint);
    // Also wait for ordinary ingress to reconcile external Office edits before cutover.
    item.status=changedOriginal&&changedTarget?'both_changed':changedOriginal?'refresh':b.fingerprint!==rcloneFingerprint(target)?'sync_required':changedTarget?'target_changed':'ready';
   }
  }
  if(b&&item.status!=='excluded'){try{assertIdleDocument(db,b.document_id);}catch{item.status='local_conflict';}}
  items.push(item);
 }
 const safe=new Set(['excluded','ready','target_changed']);
 return {connectionId,officeOnly:officeOnly(db,connectionId),items,canActivate:items.every(i=>safe.has(i.status))};
}
function assertIdleDocument(db:Database,id:string){
 if(db.prepare(`SELECT 1 FROM office_sessions WHERE document_id=? AND superseded=0 AND (expires_at>? OR pending_operation_id IS NOT NULL)
 UNION ALL SELECT 1 FROM provider_delivery_attempts WHERE document_id=? AND state NOT IN ('confirmed','retired')
 UNION ALL SELECT 1 FROM provider_ingress_snapshots WHERE document_id=? AND state IN ('pending','receiving','staged','conflict')`).get(id,Date.now(),id,id))throw new ProviderError('PROVIDER_CONFLICT');
}
/** Prepares ordinary journaled deliveries. Never moves/deletes Google originals or changes Drive ACLs. */
export async function prepareCutover(db:Database,store:BlobStore,connectionId:string,client:Client,scope:ProviderCheck,entries:RcloneEntry[],exclude?:readonly string[]):Promise<CutoverReport>{
 const mount=connection(db,connectionId),report=cutoverReport(db,connectionId,entries,exclude);
 if(report.officeOnly)throw new ProviderError('SOURCE_SAVE_UNSUPPORTED');
 if(report.items.some(i=>['both_changed','missing_target','local_conflict'].includes(i.status)))throw new ProviderError('PROVIDER_CONFLICT');
 const ids=exclude??report.items.filter(i=>i.status==='excluded').map(i=>i.originalId);
 transaction(db,()=>{scope.check();db.prepare('DELETE FROM rclone_cutover_exclusions WHERE connection_id=?').run(connectionId);for(const id of ids){db.prepare('INSERT INTO rclone_cutover_exclusions VALUES(?,?)').run(connectionId,id);db.prepare('DELETE FROM rclone_native_queue WHERE document_id IN(SELECT document_id FROM provider_source_bindings WHERE connection_id=? AND reference=?)').run(connectionId,id);}});
 const docs=new DocumentService(db,store),maxBytes=(db.prepare('SELECT document_limit_bytes n FROM administration_state WHERE id=1').get() as {n:number}).n;
 for(const item of report.items){
  await scope.check();if(item.status==='sync_required'){if(item.documentId)db.prepare('UPDATE provider_sync_checks SET due_at=0 WHERE document_id=?').run(item.documentId);continue;}
  if(!['create','migrate','refresh'].includes(item.status))continue;
  const original=entries.find(e=>e.ID===item.originalId)!;
  if(item.documentId)assertIdleDocument(db,item.documentId);
  if(item.status==='migrate'){await new NativeMigration(db,store).migrate(item.documentId!,client,scope,entries);continue;}
  const reader=new RcloneDriveAdapter({runtime:client.runtime,reference:original.ID,path:original.Path,maxBytes,check:()=>{scope.check();}},client);
  try{
   const remote=await reader.read(original.ID,scope),blob=await store.put(remote.bytes,{maxBytes,signal:scope.signal});
   const format=rcloneNativeFormat(original)!;await validateOfficeFile(store,blob,format,{signal:scope.signal,maxExpandedBytes:512*1024**2});await scope.check();
   if(remote.fingerprint!==rcloneFingerprint(original))throw new ProviderError('PROVIDER_CONFLICT');
   if(item.status==='create'){
    const parentPath=original.Path.includes('/')?original.Path.slice(0,original.Path.lastIndexOf('/')):'';
    const parentEntry=parentPath?entries.find(e=>e.Path===parentPath&&e.IsDir):null;
    const parent=parentPath?db.prepare('SELECT resource_id FROM provider_google_folders WHERE connection_id=? AND reference=?').get(connectionId,parentEntry?.ID??'') as {resource_id:string}|undefined:null;
    if(parentPath&&!parent)throw new ProviderError('PROVIDER_CONFLICT');
    const created=transaction(db,()=>{scope.check();if(db.prepare('SELECT 1 FROM provider_source_bindings WHERE connection_id=? AND reference=?').get(connectionId,original.ID))throw new ProviderError('PROVIDER_CONFLICT');const doc=docs.commitPreparedCreate({localOnly:true,userId:mount.actor_id,parentId:parent?.resource_id??mount.folder_id,groupId:mount.group_id,title:original.Name.slice(0,200),format},blob);bindExistingSource(db,{documentId:doc.documentId,connectionId,reference:original.ID,fingerprint:remote.fingerprint,confirmedRevision:1,confirmedDigest:blob.digest,confirmedSize:blob.size,now:Date.now()});return doc;});
    await new NativeMigration(db,store).migrate(created.documentId,client,scope,entries);
   }else{
    const target=entries.find(e=>e.ID===item.targetId)!;
    if(rcloneFingerprint(await client.stat(target.Path,scope))!==rcloneFingerprint(target))throw new ProviderError('PROVIDER_CONFLICT');
    const hash=createHash('md5');for await(const part of await store.read(blob.digest)){await scope.check();hash.update(part);}const md5=hash.digest('hex');
    transaction(db,()=>{
     scope.check();assertIdleDocument(db,item.documentId!);
     const current= db.prepare('SELECT d.local_revision,b.fingerprint,b.confirmed_revision FROM documents d JOIN provider_source_bindings b ON b.document_id=d.id WHERE d.id=?').get(item.documentId) as {local_revision:number;fingerprint:string;confirmed_revision:number};
     if(!current||current.local_revision!==current.confirmed_revision||current.fingerprint!==rcloneFingerprint(target))throw new ProviderError('PROVIDER_CONFLICT');
     const saved=docs.commitPreparedSave({userId:mount.actor_id,documentId:item.documentId!,baseRevision:current.local_revision},blob);
     db.prepare(`INSERT INTO rclone_cutover_refreshes VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(document_id) DO UPDATE SET original_fingerprint=excluded.original_fingerprint,target_fingerprint=excluded.target_fingerprint,digest=excluded.digest,size=excluded.size,md5=excluded.md5,revision=excluded.revision,prepared_at=excluded.prepared_at`).run(item.documentId,remote.fingerprint,rcloneFingerprint(target),blob.digest,blob.size,md5,saved.revision,Date.now());
    });
   }
  }finally{await reader.close();}
 }
 return cutoverReport(db,connectionId,entries);
}
