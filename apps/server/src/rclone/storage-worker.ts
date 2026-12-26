import {randomUUID,createHash} from 'node:crypto';
import {transaction,type Database} from '../database.ts';
import type {BlobStore} from '../storage/blobs.ts';
import {DocumentService} from '../documents.ts';
import {AccessService} from '../access.ts';
import {bindExistingSource} from '../providers/source-bindings.ts';
import {ProviderError,type ProviderCheck} from '../providers/adapter.ts';
import {RcloneClient,rcloneEntry,rcloneFingerprint,rclonePath,type RcloneRuntime,type RcloneEntry} from './client.ts';
import {RcloneDriveAdapter} from './adapter.ts';
type Mount={connection_id:string;binary_path:string;config_path:string;mount_path:string;staging_path:string;actor_id:string;group_id:string;folder_id:string|null;revision:number};
export function mountRuntime(m:Pick<Mount,'binary_path'|'config_path'|'mount_path'|'staging_path'>):RcloneRuntime{return {binary:m.binary_path,config:m.config_path,mount:m.mount_path,staging:m.staging_path};}
const filename=(value:string)=>{const cleaned=value.replace(/[\\/:\x00-\x1f\x7f]/g,'_').trim();return !cleaned||cleaned==='.'||cleaned==='..'?'Untitled':cleaned.slice(0,180);};
/** Finish an in-flight verified import, then yield before a backlog monopolizes the source slot. */
export function* rcloneImportTurn<T>(entries:Iterable<T>,clock=()=>performance.now()):Generator<T>{
 const started=clock();let attempted=false;
 for(const entry of entries){if(attempted&&clock()-started>=5000)return;attempted=true;yield entry;}
}
export function rcloneImportRetryMs(code:string){
 // A newly listed file can still be invisible through the mount or change during its first read.
 return ['PROVIDER_UNAVAILABLE','PROVIDER_CONFLICT','PROVIDER_SOURCE_CHANGED','ENOENT'].includes(code)?5000:60000;
}
/** Only existing binary files enter discovery. Never materialize native Google files. */
export function pendingRcloneImports(entries:RcloneEntry[],bound:(e:RcloneEntry)=>boolean,retry:ReadonlyMap<string,number>,now:number){
 const supported=new Set(['md','markdown','docx','xlsx','pptx','canvas','drawio','pdf','txt','csv','odt','ods','odp','doc','xls','ppt','png','jpg','jpeg','webp','svg','gif']);
 return entries.filter(e=>
  !e.IsDir&&!e.MimeType.startsWith('application/vnd.google-apps.')&&
  !bound(e)&&(retry.get(e.ID)??0)<=now&&
  supported.has(e.Name.split('.').at(-1)?.toLowerCase()??'')
 ).sort((a,b)=>Date.parse(b.ModTime)-Date.parse(a.ModTime)).slice(0,25);
}
/** One bounded catalogue scan per connection, sharing the provider source slot.
 * Existing accepted-save/preview/ACL journals remain authoritative. */
export class RcloneStorageWorker{
 /** One batch per scheduler page. A retained, unobserved destination (seen_at=0)
  * cannot borrow freshness from the mount. Fall through on any uncertainty. */
 static async unchanged(db:Database,ids:string[],now:number){
  const result=new Set<string>();
  if(!ids.length)return result;
  const rows=(await db.prepare(`SELECT b.document_id,b.reference,b.fingerprint,e.metadata
    FROM provider_source_bindings b
    JOIN documents d ON d.id=b.document_id AND d.local_revision=b.confirmed_revision AND d.provider_revision=d.local_revision
    JOIN provider_connections c ON c.id=b.connection_id AND c.enabled=1 AND c.provider='google'
    JOIN rclone_drive_mounts m ON m.connection_id=c.id
    JOIN rclone_drive_entries e ON e.connection_id=c.id AND e.reference=b.reference
    WHERE b.document_id IN (${ids.map(()=>'?').join(',')})
    AND m.error_code IS NULL AND m.scanned_at BETWEEN ? AND ? AND e.seen_at>0 AND e.seen_at<=m.scanned_at
    AND NOT EXISTS (SELECT 1 FROM provider_ingress_snapshots i WHERE i.document_id=b.document_id)
    AND NOT EXISTS (SELECT 1 FROM provider_sync_actions a WHERE a.document_id=b.document_id AND a.state='queued')`).all(...ids,now-60000,now)) as {document_id:string;reference:string;fingerprint:string;metadata:string}[];
  for(const row of rows){
   try{
    const entry=rcloneEntry(JSON.parse(row.metadata));
    if(!entry.IsDir&&entry.ID===row.reference&&rcloneFingerprint(entry)===row.fingerprint)result.add(row.document_id);
   }catch{/* Leave malformed entries to the normal guarded worker. */}
  }
  return result;
 }
 private db:Database;private store:BlobStore;private importRetries=new Map<string,Map<string,number>>();
 private createClient:(runtime:RcloneRuntime)=>RcloneClient;
 constructor(db:Database,store:BlobStore,options:{createClient?:(runtime:RcloneRuntime)=>RcloneClient}={}){this.db=db;this.store=store;this.createClient=options.createClient??(runtime=>new RcloneClient(runtime));}
 async runOnce(signal?:AbortSignal){if(signal?.aborted)return 'idle';
 const now=Date.now();
 const due=async (now:number)=>(await this.db.prepare(`SELECT m.*,s.actor_id,s.group_id,p.folder_id,c.revision FROM rclone_drive_mounts m JOIN provider_connections c ON c.id=m.connection_id JOIN google_storage_mounts s ON s.connection_id=m.connection_id JOIN provider_mounts p ON p.connection_id=m.connection_id JOIN users u ON u.id=s.actor_id WHERE c.enabled=1 AND u.active=1 AND u.admin_role='giga' AND (m.next_scan_at<=? OR EXISTS(SELECT 1 FROM google_storage_exports e WHERE e.connection_id=m.connection_id AND e.state!='confirmed' AND e.next_attempt_at<=?)) ORDER BY m.next_scan_at LIMIT 1`).get(now,now)) as Mount|undefined;
 // Never reserve the global writer lock for an empty scan. A mount may
 // change between this hint and the claim, so always recheck inside.
 if(!(await due(now)))return 'idle';
 const slot=randomUUID();
 const mount=(await transaction(this.db,async ()=>{
  const now=Date.now();
  if((await this.db.prepare("SELECT 1 FROM worker_slots WHERE name='provider-source' AND lease_until>?").get(now)))return null;
  const row=(await due(now));
  if(row)(await this.db.prepare("INSERT INTO worker_slots VALUES('provider-source',?,?) ON CONFLICT(name) DO UPDATE SET token=excluded.token,lease_until=excluded.lease_until").run(slot,now+30000));return row;}));if(!mount)return 'idle';
 const scanStarted=performance.now();
 const controller=new AbortController(),scope:ProviderCheck={signal:AbortSignal.any([controller.signal,...signal?[signal]:[]]),check:async ()=>{if(controller.signal.aborted||signal?.aborted)throw new ProviderError('PROVIDER_CANCELLED');if(!(await this.db.prepare("SELECT 1 FROM worker_slots WHERE name='provider-source' AND token=? AND lease_until>?").get(slot,Date.now())))throw new ProviderError('LEASE_LOST');if(!(await this.db.prepare('SELECT 1 FROM provider_connections WHERE id=? AND enabled=1 AND revision=?').get(mount.connection_id,mount.revision)))throw new ProviderError('PROVIDER_CONFIG_CHANGED');}},heartbeat=setInterval(async ()=>{try{(await scope.check());(await this.db.prepare("UPDATE worker_slots SET lease_until=? WHERE name='provider-source' AND token=?").run(Date.now()+30000,slot));}catch{controller.abort();}},10000),deadline=setTimeout(()=>controller.abort(),1800000),access=new AccessService(this.db);
 try{const client=this.createClient(mountRuntime(mount)),entries=await client.list(scope),paths=new Map(entries.map(e=>[e.Path,e])),byId=new Map(entries.map(e=>[e.ID,e])),folders=new Map<string,string|null>([['',mount.folder_id]]);
 const catalogueMs=Math.round(performance.now()-scanStarted);
 (await scope.check());const replacements=(await publishRcloneCatalogue(this.db,mount.connection_id,entries));

 const sorted=entries.filter(e=>e.IsDir).sort((a,b)=>a.Path.split('/').length-b.Path.split('/').length);
 // One snapshot for unchanged folders. Recheck the lease before mutations.
 const knownFolders=new Map(((await this.db.prepare('SELECT f.reference,f.resource_id,f.title,r.trashed FROM provider_google_folders f JOIN resources r ON r.id=f.resource_id WHERE f.connection_id=?').all(mount.connection_id)) as {reference:string;resource_id:string;title:string;trashed:number}[]).map(row=>[row.reference,row]));
 for(const e of sorted){
   const parent=folders.get(e.Path.includes('/')?e.Path.slice(0,e.Path.lastIndexOf('/')):'');
   if(parent===undefined)continue;
   const known=knownFolders.get(e.ID);
   if(known?.trashed)continue;
   if(known&&known.title===e.Name.slice(0,200)){folders.set(e.Path,known.resource_id);continue;}
   await scope.check();
   let existing=(await this.db.prepare('SELECT f.resource_id,r.trashed FROM provider_google_folders f JOIN resources r ON r.id=f.resource_id WHERE f.connection_id=? AND f.reference=?').get(mount.connection_id,e.ID)) as {resource_id:string;trashed:number}|undefined;if(existing?.trashed)continue;if(!existing){const reserved=(await this.db.prepare('SELECT resource_id FROM rclone_drive_folder_exports WHERE connection_id=? AND path=?').get(mount.connection_id,e.Path)) as {resource_id:string}|undefined;const id=reserved?.resource_id??randomUUID();(await transaction(this.db,async ()=>{if(!reserved)(await this.db.prepare("INSERT INTO resources(id,kind,parent_id,owner_id,group_id) VALUES(?,'folder',?,?,?)").run(id,parent,mount.actor_id,mount.group_id));(await this.db.prepare('INSERT INTO provider_google_folders VALUES(?,?,?,?,?)').run(id,mount.connection_id,e.ID,e.Name.slice(0,200),Date.now()));}));existing={resource_id:id,trashed:0};}else (await this.db.prepare('UPDATE provider_google_folders SET title=? WHERE resource_id=? AND title<>?').run(e.Name.slice(0,200),existing.resource_id,e.Name.slice(0,200)));folders.set(e.Path,existing.resource_id);}
 (await scope.check());
 // Import visible Drive files before starting outbound folder and document uploads.
 const bound=new Set(((await this.db.prepare('SELECT reference FROM provider_source_bindings WHERE connection_id=? UNION SELECT original_reference AS reference FROM rclone_native_migrations WHERE connection_id=?').all(mount.connection_id,mount.connection_id)) as {reference:string}[]).map(r=>r.reference)),reservedPaths=new Set(((await this.db.prepare('SELECT x.path FROM rclone_drive_exports x JOIN google_storage_exports e ON e.document_id=x.document_id WHERE e.connection_id=? UNION SELECT path FROM rclone_native_migrations WHERE connection_id=?').all(mount.connection_id,mount.connection_id)) as {path:string}[]).map(r=>r.path));
 let retries=this.importRetries.get(mount.connection_id);if(!retries){retries=new Map();this.importRetries.set(mount.connection_id,retries);}for(const id of retries.keys())if(!byId.has(id))retries.delete(id);
 const importsStarted=performance.now();let importAttempts=0;
 const {document_limit_bytes:documentLimit}=(await this.db.prepare('SELECT document_limit_bytes FROM administration_state WHERE id=1').get()) as {document_limit_bytes:number};
 const candidates=pendingRcloneImports(entries,e=>bound.has(e.ID)||reservedPaths.has(e.Path),retries,Date.now());
 for(const e of rcloneImportTurn(candidates)){
  const parentPath=e.Path.slice(0,Math.max(0,e.Path.lastIndexOf('/')));
  const parent=folders.get(parentPath);
  if(parent===undefined||parent&&!(await access.allows(mount.actor_id,parent,'write')))continue;
  const format=e.Name.split('.').at(-1)!.toLowerCase();
  importAttempts++;
  const reader=new RcloneDriveAdapter({
   runtime:mountRuntime(mount),reference:e.ID,path:e.Path,parentId:paths.get(parentPath)?.ID,
   maxBytes:documentLimit,check:async ()=>{(await scope.check());},
  },client);
  try{
   const replacement=replacements.get(e.ID);
   const digest=e.Hashes.sha256?.toLowerCase();
   // Only Drive-backed stores can register a lazy original. Never bulk-download
   // unverified GIFs. A replacement must finish a verified read before switching.
   const lazy=format==='gif'&&this.store.backend==='rclone'&&!replacement;
   if(lazy&&(!digest||!/^[a-f0-9]{64}$/.test(digest)||e.MimeType!=='image/gif'||e.Size>documentLimit))
    throw new ProviderError('PROVIDER_SOURCE_CHANGED');
   const blob=lazy?{digest:digest!,size:e.Size}:await this.store.put(
    (await reader.readFromCatalogue(e,scope)).bytes,
    {maxBytes:Math.min(e.Size,documentLimit),signal:scope.signal});
   await scope.check();
   (await transaction(this.db,async ()=>{
    const documents=new DocumentService(this.db,this.store);
    const input={
     localOnly:true,userId:mount.actor_id,parentId:parent,groupId:mount.group_id,title:e.Name.slice(0,200),format,
    };
    const created=lazy?(await documents.registerDriveGif(input,blob)):(await documents.commitPreparedCreate(input,blob));
    (await bindExistingSource(this.db,{
     documentId:created.documentId,connectionId:mount.connection_id,reference:e.ID,fingerprint:rcloneFingerprint(e),
     confirmedRevision:1,confirmedDigest:blob.digest,confirmedSize:blob.size,now:Date.now(),
    }));
    if(replacement){
     const result=(await this.db.prepare('UPDATE rclone_drive_entries SET reference=?,metadata=?,seen_at=? WHERE connection_id=? AND path=? AND reference=?')
      .run(e.ID,replacement.metadata,Date.now(),mount.connection_id,e.Path,replacement.prior));
     if(result.changes!==1)throw new ProviderError('PROVIDER_SOURCE_CHANGED');
    }
   }));
   retries.delete(e.ID);
  }catch(error){
   await scope.check();
   const code=error instanceof ProviderError?error.code:(error as NodeJS.ErrnoException)?.code==='ENOENT'?'ENOENT':'IMPORT_FAILED';
   retries.set(e.ID,Date.now()+rcloneImportRetryMs(code));
   console.warn(JSON.stringify({rcloneImportError:code,connectionId:mount.connection_id,reference:e.ID}));
  }finally{await reader.close();}
 }
 const importMs=Math.round(performance.now()-importsStarted);
 // Share one outbound budget across folder creation and uploads so discovery gets another turn.
 const outboundDeadline=performance.now()+5000;
 // Export empty folders too; creation does not wait for a document upload.
 // Only the mount root may be NULL. Plain equality on deeper levels lets
 // PostgreSQL use resources_parent; documents never own child folders.
 const localFolders=(await this.db.prepare(`WITH RECURSIVE t(id,parent_id,depth) AS (
   SELECT r.id,r.parent_id,1 FROM resources r
   WHERE r.parent_id IS NOT DISTINCT FROM ? AND r.kind='folder' AND r.trashed=0
     AND NOT EXISTS(SELECT 1 FROM provider_mounts other WHERE other.folder_id=r.id AND other.connection_id<>?)
   UNION ALL
   SELECT r.id,r.parent_id,t.depth+1 FROM resources r JOIN t ON r.parent_id=t.id
   WHERE r.kind='folder' AND r.trashed=0 AND t.depth<31
     AND NOT EXISTS(SELECT 1 FROM provider_mounts other WHERE other.folder_id=r.id AND other.connection_id<>?)
 ) SELECT t.id,t.parent_id,COALESCE(n.name,'Folder') AS title FROM t
   LEFT JOIN folder_names n ON n.resource_id=t.id ORDER BY t.depth LIMIT 1000`).all(mount.folder_id,mount.connection_id,mount.connection_id)) as {id:string;parent_id:string|null;title:string}[];
 const localPaths=new Map<string,string>();if(mount.folder_id)localPaths.set(mount.folder_id,'');for(const e of sorted){const local=folders.get(e.Path);if(local)localPaths.set(local,e.Path);}for(const f of localFolders){if(performance.now()>=outboundDeadline)break;if(localPaths.has(f.id))continue;const parent=f.parent_id===mount.folder_id?'':f.parent_id?localPaths.get(f.parent_id):undefined;if(parent===undefined||!(await access.allows(mount.actor_id,f.id,'write')))continue;let reservation=(await this.db.prepare('SELECT path FROM rclone_drive_folder_exports WHERE resource_id=? AND connection_id=?').get(f.id,mount.connection_id)) as {path:string}|undefined;if(!reservation){let path=(parent?parent+'/':'')+filename(f.title),suffix=0;while(paths.has(path)||(await this.db.prepare('SELECT 1 FROM rclone_drive_folder_exports WHERE connection_id=? AND path=?').get(mount.connection_id,path))){path=(parent?parent+'/':'')+filename(f.title)+'-'+f.id.slice(0,8)+(++suffix>1?'-'+suffix:'');}(await this.db.prepare('INSERT INTO rclone_drive_folder_exports VALUES(?,?,?)').run(f.id,mount.connection_id,path));reservation={path};}const path=reservation.path,e=paths.get(path)??await client.mkdir(path,scope);if(!e.IsDir)throw new ProviderError('PROVIDER_CONFLICT');await scope.check();(await this.db.prepare('INSERT INTO provider_google_folders VALUES(?,?,?,?,?) ON CONFLICT(resource_id) DO NOTHING').run(f.id,mount.connection_id,e.ID,f.title,Date.now()));(await this.record(mount,e));paths.set(path,e);byId.set(e.ID,e);localPaths.set(f.id,path);}
 const exports=(await this.db.prepare("SELECT e.*,d.title,d.format,r.parent_id,v.digest,v.size FROM google_storage_exports e JOIN documents d ON d.id=e.document_id JOIN resources r ON r.id=d.id JOIN document_versions v ON v.document_id=d.id AND v.revision=e.revision WHERE e.connection_id=? AND e.state!='confirmed' AND r.trashed=0 AND e.next_attempt_at<=? LIMIT 10").all(mount.connection_id,Date.now())) as {document_id:string;revision:number;actor_id:string;title:string;format:string;parent_id:string|null;digest:string;size:number}[];
 for(const x of exports){if(performance.now()>=outboundDeadline)break;await scope.check();if(!(await access.allows(x.actor_id,x.document_id,'write'))||!(await access.allows(x.actor_id,x.document_id,'read')))continue;const parent=x.parent_id===mount.folder_id?'':x.parent_id?localPaths.get(x.parent_id):undefined;if(parent===undefined)continue;let reservation=(await this.db.prepare('SELECT path,digest,size FROM rclone_drive_exports WHERE document_id=?').get(x.document_id)) as {path:string;digest:string;size:number}|undefined;if(!reservation){let path=(parent?parent+'/':'')+filename(x.title);if(paths.has(path)||(await this.db.prepare('SELECT 1 FROM rclone_drive_exports WHERE path=?').get(path)))path+='-'+x.document_id.slice(0,8);reservation={path,digest:x.digest,size:x.size};(await this.db.prepare('INSERT INTO rclone_drive_exports VALUES(?,?,?,?)').run(x.document_id,path,x.digest,x.size));}if(!await this.store.verify({digest:x.digest,size:x.size},scope.signal))throw new ProviderError('PROVIDER_SOURCE_CHANGED');if(reservation.digest!==x.digest||reservation.size!==x.size)throw new ProviderError('PROVIDER_CONFLICT');const hash=createHash('md5');for await(const part of await this.store.read(x.digest)){await scope.check();hash.update(part);}const md5=hash.digest('hex');let remote=paths.get(reservation.path);if(!remote){(await this.db.prepare("UPDATE google_storage_exports SET state='dispatched' WHERE document_id=?").run(x.document_id));remote=await client.upload(await this.store.localFile(x.digest),reservation.path,scope,true);}if(remote.IsDir||remote.Size!==x.size||remote.Hashes.md5.toLowerCase()!==md5)throw new ProviderError('PROVIDER_CONFLICT');await scope.check();(await this.record(mount,remote));(await transaction(this.db,async ()=>{(await scope.check());if(!(await access.allows(x.actor_id,x.document_id,'write')))throw new ProviderError('ACCESS_DENIED');(await bindExistingSource(this.db,{documentId:x.document_id,connectionId:mount.connection_id,reference:remote!.ID,fingerprint:rcloneFingerprint(remote!),confirmedRevision:x.revision,confirmedDigest:x.digest,confirmedSize:x.size,now:Date.now()}));(await this.db.prepare("UPDATE google_storage_exports SET reference=?,state='confirmed',error_code=NULL WHERE document_id=?").run(remote!.ID,x.document_id));}));paths.set(remote.Path,remote);}
 const totalMs=Math.round(performance.now()-scanStarted);if(importAttempts||totalMs>=10000)console.info(JSON.stringify({rcloneScan:'completed',connectionId:mount.connection_id,entries:entries.length,catalogueMs,importMs,importAttempts,totalMs}));
 (await this.db.prepare("UPDATE google_storage_exports SET next_attempt_at=? WHERE connection_id=? AND state!='confirmed'").run(Date.now()+5000,mount.connection_id));(await this.db.prepare('UPDATE rclone_drive_mounts SET next_scan_at=?,scanned_at=?,error_code=NULL WHERE connection_id=?').run(Date.now()+5000,Date.now(),mount.connection_id));return 'scanned';
 }catch(error){const code=error instanceof ProviderError?error.code:'PROVIDER_UNAVAILABLE';console.warn(JSON.stringify({rcloneScan:'deferred',connectionId:mount.connection_id,errorCode:code,totalMs:Math.round(performance.now()-scanStarted)}));(await this.db.prepare("UPDATE google_storage_exports SET next_attempt_at=?,error_code=? WHERE connection_id=? AND state!='confirmed'").run(Date.now()+10000,code,mount.connection_id));(await this.db.prepare('UPDATE rclone_drive_mounts SET next_scan_at=?,error_code=? WHERE connection_id=?').run(Date.now()+10000,code,mount.connection_id));return 'deferred';}finally{clearInterval(heartbeat);clearTimeout(deadline);controller.abort();(await this.db.prepare("DELETE FROM worker_slots WHERE name='provider-source' AND token=?").run(slot));}}
 private async record(m:Mount,e:RcloneEntry){(await this.db.prepare('INSERT INTO rclone_drive_entries VALUES(?,?,?,?,?) ON CONFLICT(connection_id,reference) DO UPDATE SET path=excluded.path,metadata=excluded.metadata,seen_at=excluded.seen_at').run(m.connection_id,e.ID,e.Path,JSON.stringify(e),Date.now()));}
}

/** Preserve existing Office bindings absent from an older in-flight Drive scan. */
export async function publishRcloneCatalogue(db:Database,connectionId:string,entries:RcloneEntry[]){
 const paths=new Map(entries.map(e=>[e.Path,e])),byId=new Map(entries.map(e=>[e.ID,e]));
 const replacements=new Map<string,{prior:string;metadata:string}>();
 (await transaction(db,async ()=>{
  type Row={reference:string;path:string;metadata:string;seen_at:number};
  const existing=new Map(((await db.prepare('SELECT reference,path,metadata,seen_at FROM rclone_drive_entries WHERE connection_id=?').all(connectionId)) as Row[]).map(row=>[row.reference,row]));
  const native=new Set(((await db.prepare('SELECT destination_reference FROM rclone_native_migrations WHERE connection_id=? AND committed_at IS NOT NULL').all(connectionId)) as {destination_reference:string}[]).map(row=>row.destination_reference));
  const preserve=[...existing.values()].filter(e=>native.has(e.reference)&&!byId.has(e.reference)&&!paths.has(e.path));
  const bindings=new Map(((await db.prepare('SELECT reference,document_id,fingerprint FROM provider_source_bindings WHERE connection_id=?').all(connectionId)) as {reference:string;document_id:string;fingerprint:string}[]).map(binding=>[binding.reference,binding]));
  const previousByPath=new Map([...existing.values()].map(row=>[row.path,row]));
  function metadata(e:RcloneEntry){
   const prior=previousByPath.get(e.Path);
   if(e.IsDir||!prior)return e;
   if(!e.ShadowedIds&&!prior.metadata.includes('"ShadowedIds"')&&!prior.metadata.includes('"PreviousIds"'))return e;
   const last=JSON.parse(prior.metadata) as RcloneEntry & {PreviousIds?:string[]};
   // Remember previously displayed bindings after Drive removes a losing copy.
   // A renamed object with its own path must become independently visible again.
   const previous=[...new Set([prior.reference,...(last.PreviousIds??[]),...(last.ShadowedIds??[])])]
    .filter(id=>bindings.has(id)&&!byId.has(id));
   return previous.length?{...e,PreviousIds:previous}:e;
  }
  const now=Date.now();
  const rows=[...preserve.map(row=>({...row,seen_at:0})),...[...byId.values()].map(e=>{
   const item=metadata(e),data=JSON.stringify(item),prior=previousByPath.get(e.Path);
   if(prior&&!bindings.has(e.ID)&&bindings.has(prior.reference)&&!byId.has(prior.reference)
       &&'PreviousIds' in item){
    // Keep the readable binding and block path writes until the verified import commits.
    replacements.set(e.ID,{prior:prior.reference,metadata:data});
    const old=JSON.parse(prior.metadata);
    return {...prior,seen_at:0,metadata:JSON.stringify({...old,ShadowedIds:[e.ID],PendingReplacement:true})};
   }
   return {reference:e.ID,path:e.Path,metadata:data,seen_at:now};
  })];
  const desired=new Map(rows.map(row=>[row.reference,row]));
  // Vacate every moved path before inserting any destination, including swaps and cycles.
  const removed=[...existing.values()].filter(row=>!desired.has(row.reference)||desired.get(row.reference)!.path!==row.path).map(row=>row.reference);
  const written=rows.filter(row=>{const previous=existing.get(row.reference);return !previous||previous.path!==row.path||previous.metadata!==row.metadata||previous.seen_at!==row.seen_at&&(previous.seen_at===0||row.seen_at===0);});
  const changed=entries.flatMap(e=>{
   const binding=bindings.get(e.ID);
   return !e.IsDir&&binding&&binding.fingerprint!==rcloneFingerprint(e)?[binding.document_id]:[];
  });
  if('dialect' in db&&db.dialect==='postgres'){
   if(removed.length)(await db.prepare(`DELETE FROM rclone_drive_entries WHERE connection_id=?
    AND reference IN (SELECT jsonb_array_elements_text(CAST(? AS jsonb)))`).run(connectionId,JSON.stringify(removed)));
   // Batch only the delta to avoid synchronous PostgreSQL round trips per file.
   if(written.length)(await db.prepare(`INSERT INTO rclone_drive_entries(connection_id,reference,path,metadata,seen_at)
    SELECT ?,entry.reference,entry.path,entry.metadata,entry.seen_at
    FROM jsonb_to_recordset(CAST(? AS jsonb)) AS entry(reference text,path text,metadata text,seen_at bigint)
    ON CONFLICT(connection_id,reference) DO UPDATE SET path=excluded.path,metadata=excluded.metadata,seen_at=excluded.seen_at`)
    .run(connectionId,JSON.stringify(written)));
   if(changed.length)(await db.prepare(`UPDATE provider_sync_checks SET due_at=0
    WHERE due_at<>0 AND document_id IN (SELECT jsonb_array_elements_text(CAST(? AS jsonb)))`).run(JSON.stringify(changed)));
  }else{
   const remove=db.prepare('DELETE FROM rclone_drive_entries WHERE connection_id=? AND reference=?');
   for(const reference of removed)(await remove.run(connectionId,reference));
   const insert=db.prepare('INSERT INTO rclone_drive_entries VALUES(?,?,?,?,?) ON CONFLICT(connection_id,reference) DO UPDATE SET path=excluded.path,metadata=excluded.metadata,seen_at=excluded.seen_at');
   for(const row of written)(await insert.run(connectionId,row.reference,row.path,row.metadata,row.seen_at));
   const update=db.prepare('UPDATE provider_sync_checks SET due_at=0 WHERE document_id=? AND due_at<>0');
   for(const id of changed)(await update.run(id));
  }
  // Unchanged observed entries share this timestamp. Zero marks protected native
  // destinations absent from this listing, so they cannot borrow scan freshness.
  (await db.prepare('UPDATE rclone_drive_mounts SET scanned_at=? WHERE connection_id=?').run(now,connectionId));
 }));
 return replacements;
}
