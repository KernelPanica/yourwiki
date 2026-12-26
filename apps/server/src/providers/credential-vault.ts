import {rcloneEntry,rcloneFingerprint} from '../rclone/client.ts';
import type {RcloneSource} from '../rclone/adapter.ts';
import {googleFileId} from './google-read-http.ts';
import {ingressContext} from './ingress-guards.ts';
import type {Database} from '../database.ts';
import {AccessService} from '../access.ts';
import {SecretConfigs} from './secret-config.ts';
import {ProviderError,type ProviderCheck} from './adapter.ts';
import type {Provider} from './connection-types.ts';
import {DeliveryAttempts,type DeliveryAttempt} from './delivery-attempts.ts';
import {googleManagedRecipients} from './google-grants.ts';
import {GoogleAuthPool,type GoogleAuthPoolOptions} from './google-auth-pool.ts';
import {GoogleUploadJournal} from './google-upload-journal.ts';
export type AdapterConnection={provider:Provider;config:Record<string,unknown>;reference:string};
export type GoogleAuthorization={access:(options:ProviderCheck)=>Promise<string>;invalidate:(accessToken:string)=>void|Promise<unknown>};
type Mint={documentId:string;id:string;revision:number;provider:Provider;check:()=>void|Promise<unknown>;attempt?:DeliveryAttempt};
/** Zero observation time protects native destinations retained outside the listing. */
export async function rcloneCatalogueProbe(db:Database,connectionId:string,reference:string){
 const row=(await db.prepare('SELECT e.metadata,CASE WHEN e.seen_at=0 THEN 0 WHEN m.scanned_at>e.seen_at THEN m.scanned_at ELSE e.seen_at END AS seen_at FROM rclone_drive_entries e JOIN rclone_drive_mounts m ON m.connection_id=e.connection_id WHERE e.connection_id=? AND e.reference=?').get(connectionId,reference)) as {metadata:string;seen_at:number}|undefined;
 return row?{fingerprint:rcloneFingerprint(rcloneEntry(JSON.parse(row.metadata))),checkedAt:row.seen_at}:null;
}
/** Worker-only credential boundary. Never inject into HTTP routes or DTOs. */
export class CredentialVault {
 private db:Database;private configs:SecretConfigs;private auth:GoogleAuthPool;private minted=new WeakMap<AdapterConnection,Mint>();private closed=false;private ownsAuth=true;
 constructor(db:Database,configs:SecretConfigs,options:{google?:GoogleAuthPoolOptions;authPool?:GoogleAuthPool}={}){this.db=db;this.configs=configs;if(options.authPool&&!options.authPool.belongsToDatabase(db))throw new Error('Google auth pool requires the worker database');this.ownsAuth=!options.authPool;this.auth=options.authPool??new GoogleAuthPool(db,configs,options.google);}
 belongsToDatabase(db:Database){return this.db===db&&!this.closed;}
 private live(){if(this.closed)throw new ProviderError('PROVIDER_CANCELLED');}
 private async binding(input:{documentId:string;connectionId:string;connectionRevision:number;bindingGeneration:number}){
  this.live();try{const scope=(await ingressContext(this.db,input.documentId));if(scope.connection_id!==input.connectionId||scope.connection_revision!==input.connectionRevision||scope.binding_generation!==input.bindingGeneration)throw new Error();}catch{throw new ProviderError('PROVIDER_CONFIG_CHANGED');}
 }
 /** Trusted mirror binding capability; no browser user or imported provider ACL. */
 async forBinding(input:{documentId:string;connectionId:string;connectionRevision:number;bindingGeneration:number}):Promise<AdapterConnection>{
  const pinned={...input};(await this.binding(pinned));const row=(await this.db.prepare('SELECT c.provider,c.encrypted_config,b.reference FROM provider_source_bindings b JOIN provider_connections c ON c.id=b.connection_id WHERE b.document_id=? AND c.id=? AND c.revision=? AND c.enabled=1 AND b.generation=?').get(pinned.documentId,pinned.connectionId,pinned.connectionRevision,pinned.bindingGeneration)) as any;
  try{const connection:AdapterConnection={provider:row.provider,reference:row.reference,config:this.configs.decrypt(row.encrypted_config)};this.minted.set(connection,{documentId:pinned.documentId,id:pinned.connectionId,revision:pinned.connectionRevision,provider:row.provider,check:async ()=>(await this.binding(pinned))});return connection;}catch{throw new ProviderError('PROVIDER_CONFIG_CHANGED');}
 }
 private async outgoing(input:Pick<DeliveryAttempt,'authorId'|'documentId'|'connectionRevision'|'bindingGeneration'>){
  this.live();try{const access=new AccessService(this.db);if(!(await access.allows(input.authorId,input.documentId,'read'))||!(await access.allows(input.authorId,input.documentId,'write')))throw new ProviderError('ACCESS_DENIED');const row=(await this.db.prepare('SELECT c.id AS connection_id,c.provider,c.encrypted_config,c.revision,c.enabled,b.reference,b.generation FROM provider_source_bindings b JOIN provider_connections c ON c.id=b.connection_id WHERE b.document_id=?').get(input.documentId)) as any;if(!row?.enabled||row.revision!==input.connectionRevision||row.generation!==input.bindingGeneration)throw new ProviderError('PROVIDER_CONFIG_CHANGED');return row;}catch(error){if(error instanceof ProviderError)throw error;throw new ProviderError('PROVIDER_CONFIG_CHANGED');}
 }
 async forAttempt(attempt:DeliveryAttempt):Promise<AdapterConnection>{
  const pinned={authorId:attempt.authorId,documentId:attempt.documentId,connectionRevision:attempt.connectionRevision,bindingGeneration:attempt.bindingGeneration},row=(await this.outgoing(pinned));
  try{const connection:AdapterConnection={provider:row.provider,reference:row.reference,config:this.configs.decrypt(row.encrypted_config)};this.minted.set(connection,{documentId:pinned.documentId,id:row.connection_id,revision:row.revision,provider:row.provider,attempt:{...attempt,job:{...attempt.job,payload:{...attempt.job.payload}}},check:async ()=>{(await this.outgoing(pinned));}});return connection;}catch{throw new ProviderError('PROVIDER_CONFIG_CHANGED');}
 }
 /** Canonical rclone source capability; a copied descriptor cannot borrow credentials. */
 async rcloneSource(connection:AdapterConnection):Promise<RcloneSource|null>{
  this.live();const scope=this.minted.get(connection);if(!scope||scope.provider!=='google')throw new ProviderError('PROVIDER_CONFIG_CHANGED');(await scope.check());
  const mount=(await this.db.prepare('SELECT binary_path,config_path,mount_path,staging_path FROM rclone_drive_mounts WHERE connection_id=?').get(scope.id)) as {binary_path:string;config_path:string;mount_path:string;staging_path:string}|undefined;
  if(!mount){if(process.env.YOURWIKI_DRIVE_TRANSPORT==='rclone')throw new ProviderError('PROVIDER_UNAVAILABLE');return null;}
  const reference=(await this.googleSource(connection)).reference;const entry=(await this.db.prepare('SELECT path,metadata FROM rclone_drive_entries WHERE connection_id=? AND reference=?').get(scope.id,reference)) as {path:string;metadata:string}|undefined;if(!entry)throw new ProviderError('PROVIDER_SOURCE_CHANGED');const path=entry.path,duplicate=!!JSON.parse(entry.metadata).ShadowedIds;
  const check=async ()=>{this.live();(await scope.check());const current=(await this.db.prepare('SELECT path,metadata FROM rclone_drive_entries WHERE connection_id=? AND reference=?').get(scope.id,reference)) as {path:string;metadata:string}|undefined;if(current?.path!==path||!!JSON.parse(current.metadata).ShadowedIds!==duplicate)throw new ProviderError('PROVIDER_SOURCE_CHANGED');return current;};
  const parentPath=path.includes('/')?path.slice(0,path.lastIndexOf('/')):'';const parent=parentPath?(await this.db.prepare('SELECT reference FROM rclone_drive_entries WHERE connection_id=? AND path=?').get(scope.id,parentPath)) as {reference:string}|undefined:undefined;return {duplicate,maxBytes:((await this.db.prepare('SELECT document_limit_bytes AS n FROM administration_state WHERE id=1').get()) as {n:number}).n,parentId:parent?.reference,probe:async ()=>{(await check());return (await rcloneCatalogueProbe(this.db,scope.id,reference));},runtime:{binary:mount.binary_path,config:mount.config_path,mount:mount.mount_path,staging:mount.staging_path},reference,path,check,record:async metadata=>{
   const current=(await check()),{PreviousIds}=JSON.parse(current.metadata);
   const next=PreviousIds?{...metadata as object,PreviousIds}:metadata;
   const update=this.db.prepare('UPDATE rclone_drive_entries SET metadata=?,seen_at=? WHERE connection_id=? AND reference=? AND metadata=?');
   if((await update.run(JSON.stringify(next),Date.now(),scope.id,reference,current.metadata)).changes!==1)throw new ProviderError('PROVIDER_SOURCE_CHANGED');
  }};
 }
 /** Outgoing-only private receipt capability; caller copies cannot select another attempt. */
 async googleUploads(connection:AdapterConnection){
  this.live();const scope=this.minted.get(connection);if(!scope?.attempt||scope.provider!=='google')throw new ProviderError('PROVIDER_CONFIG_CHANGED');(await scope.check());const attempt=scope.attempt,journal=new GoogleUploadJournal(this.db,this.configs),check=async ()=>{this.live();(await scope.check());};
  return Object.freeze({
   reserve:async (now?:number)=>{(await check());return (await journal.reserve(attempt,now));},
   load:async (now?:number)=>{(await check());return (await journal.load(attempt,now));},
   markInitiating:async (now?:number)=>{(await check());(await journal.markInitiating(attempt,now));},
   attach:async (url:string,now?:number)=>{(await check());(await journal.attach(attempt,url,now));},
   markDispatched:async (now?:number)=>{(await check());(await journal.markDispatched(attempt,now));},
   markUnknown:async (now?:number)=>{this.live();(await journal.markUnknown(attempt,now));}
  });
 }
 /** Outgoing capability only: a read-side binding cannot mint a Google writer. */
 async googleWriteAuthority(connection:AdapterConnection){
  this.live();const scope=this.minted.get(connection);if(!scope?.attempt||scope.provider!=='google')throw new ProviderError('SOURCE_SAVE_UNSUPPORTED');const attempt=scope.attempt,journal=new DeliveryAttempts(this.db);
  const check=async ()=>{this.live();(await scope.check());try{(await journal.check(attempt));}catch(error){if(error&&typeof error==='object'&&'code' in error&&error.code==='ACCESS_DENIED')throw new ProviderError('ACCESS_DENIED');throw new ProviderError('LEASE_LOST');}};(await check());return Object.freeze({operationId:attempt.id,check});
 }
 /** Canonical internal source descriptor. Never serialize root/reference as a public DTO. */
 async googleSource(connection:AdapterConnection):Promise<Readonly<{root:string;reference:string;format:string;fingerprint:string;check:()=>void|Promise<unknown>;checkBaseline:()=>void|Promise<unknown>}>>{
  this.live();const scope=this.minted.get(connection);if(!scope||scope.provider!=='google')throw new ProviderError('PROVIDER_CONFIG_CHANGED');(await scope.check());
  try{
   const row=(await this.db.prepare('SELECT c.encrypted_config,b.reference,b.fingerprint,d.format FROM provider_source_bindings b JOIN provider_connections c ON c.id=b.connection_id JOIN documents d ON d.id=b.document_id WHERE b.document_id=? AND c.id=? AND c.revision=? AND c.enabled=1').get(scope.documentId,scope.id,scope.revision)) as {encrypted_config:string;reference:string;fingerprint:string;format:string}|undefined;
   if(!row)throw new Error();const config=this.configs.decrypt(row.encrypted_config),root=googleFileId(config.root),reference=googleFileId(row.reference);if(typeof row.format!=='string'||!/^[a-z0-9][a-z0-9.-]{0,31}$/.test(row.format))throw new Error();(await scope.check());
   const format=row.format,fingerprint=row.fingerprint;if(typeof fingerprint!=='string'||!fingerprint||fingerprint.length>1024||/[\x00-\x1f\x7f]/.test(fingerprint))throw new Error();
   return Object.freeze({root,reference,format,fingerprint,check:async ()=>(await scope.check()),checkBaseline:async ()=>{(await scope.check());const current=(await this.db.prepare('SELECT b.reference,b.fingerprint,d.format FROM provider_source_bindings b JOIN documents d ON d.id=b.document_id WHERE b.document_id=?').get(scope.documentId)) as {reference:string;fingerprint:string;format:string}|undefined;if(!current||current.reference!==reference||current.fingerprint!==fingerprint||current.format!==format)throw new ProviderError('PROVIDER_CONFLICT');}});
  }catch(error){if(error instanceof ProviderError&&error.code==='PROVIDER_CANCELLED')throw error;throw new ProviderError('PROVIDER_CONFIG_CHANGED');}
 }
 /** Opaque object identity prevents callers from borrowing another vault/connection's shared auth. */
 async google(connection:AdapterConnection):Promise<GoogleAuthorization>{
  this.live();const scope=this.minted.get(connection);if(!scope||scope.provider!=='google')throw new ProviderError('PROVIDER_CONFIG_CHANGED');(await scope.check());
  return Object.freeze({
   access:async(options:ProviderCheck)=>{(await scope.check());return (await this.auth.access(scope.id,scope.revision,{signal:options.signal,check:async()=>{(await scope.check());await options.check();(await scope.check());}}));},
   invalidate:async (token:string)=>{(await scope.check());this.auth.invalidate(scope.id,scope.revision,token);}
  });
 }
 /** Scoped managed-sharing evidence for metadata/ancestor checks, never local ACL authority. */
 async googleRecipients(connection:AdapterConnection):Promise<(reference:string,options:ProviderCheck)=>Promise<readonly string[]>>{
  this.live();const scope=this.minted.get(connection);if(!scope||scope.provider!=='google')throw new ProviderError('PROVIDER_CONFIG_CHANGED');(await scope.check());
  return async(reference,options)=>{
   const check=async()=>{if(options.signal?.aborted)throw new ProviderError('PROVIDER_CANCELLED');(await scope.check());await options.check();(await scope.check());if(options.signal?.aborted)throw new ProviderError('PROVIDER_CANCELLED');};
   await check();const recipients=(await googleManagedRecipients(this.db,scope.id,scope.revision,reference));await check();return recipients;
  };
 }
 async persistRefresh(connection:AdapterConnection,token:string){this.live();const scope=this.minted.get(connection);if(!scope)throw new ProviderError('PROVIDER_CONFIG_CHANGED');(await scope.check());const row=(await this.db.prepare('SELECT encrypted_config FROM provider_connections WHERE id=? AND revision=? AND enabled=1').get(scope.id,scope.revision)) as {encrypted_config:string}|undefined;if(!row)throw new ProviderError('PROVIDER_CONFIG_CHANGED');(await this.db.prepare('UPDATE provider_connections SET encrypted_config=? WHERE id=? AND revision=?').run(this.configs.encrypt({...this.configs.decrypt(row.encrypted_config),refresh_token:token}),scope.id,scope.revision));}
 async close():Promise<void>{this.closed=true;return this.ownsAuth?(await this.auth.close()):(await Promise.resolve());}
}
