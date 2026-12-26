import {ProviderError} from './adapter.ts';
import {commitIngressSnapshot,type IngressReceipt} from './ingress-commit.ts';
import {randomUUID,createHash} from 'node:crypto';
import {transaction,type Database} from '../database.ts';
import {DocumentError} from '../document-errors.ts';
import {JobQueue,type ClaimedJob} from '../jobs.ts';
import {BlobTooLargeError,type BlobStore,type BlobRef} from '../storage/blobs.ts';
import {ingressContext,ingressGuard,type IngressBaseline} from './ingress-guards.ts';
export type IngressInput={job:ClaimedJob;slotToken:string;documentId:string;connectionRevision:number;baseLocalRevision:number;baseProviderRevision:number;baseFingerprint:string;observedFingerprint:string;declaredSize:number;sizingMode?:'exact'|'bounded';observedAt:number};
export type IngressState='pending'|'receiving'|'staged'|'conflict'|'applied'|'failed'|'discarding'|'discarded';
export type IngressRow=IngressBaseline&{id:string;generation:number;source_key:string;observed_fingerprint:string;observed_at:number;namespace_id:string;declared_size:number;sizing_mode:'exact'|'bounded';reserved_bytes:number;state:IngressState;digest:string|null;size:number|null;error_code:string|null;receipt:string|null;lease_job_id:string;lease_token:string;slot_token:string;lease_until:number;created_at:number;updated_at:number};
export type IngressSnapshot={id:string;documentId:string;generation:number;state:IngressState;blob:BlobRef|null;errorCode:string|null;reservedBytes:number};
function invalid():never{throw new DocumentError('INVALID_INGRESS');}
function time(now:number){if(!Number.isSafeInteger(now)||now<0||now>Number.MAX_SAFE_INTEGER-30000)invalid();}
function fingerprint(value:unknown):value is string{return typeof value==='string'&&value.length>0&&value.length<=1024&&!/[\x00-\x1f\x7f]/.test(value)&&Buffer.from(value).toString('utf8')===value;}
/** Private snapshot repository. No method is an HTTP byte/digest authority. */
export class ProviderIngress {
 private db:Database;private store:BlobStore;private queue:JobQueue;private clock:()=>number;private maxPending:number;private maxRecords:number;
 constructor(db:Database,store:BlobStore,options:{clock?:()=>number;maxPendingBytes?:number;maxRecords?:number}={}){this.db=db;this.store=store;this.queue=new JobQueue(db);this.clock=options.clock??Date.now;this.maxPending=options.maxPendingBytes??16*1024**3;this.maxRecords=options.maxRecords??100000;if(!Number.isSafeInteger(this.maxPending)||this.maxPending<0||this.maxPending>16*1024**3||!Number.isSafeInteger(this.maxRecords)||this.maxRecords<1||this.maxRecords>100000)invalid();}
 private async row(id:string){return (await this.db.prepare('SELECT * FROM provider_ingress_snapshots WHERE id=?').get(id)) as IngressRow|undefined;}
 private result(row:IngressRow):IngressSnapshot{return {id:row.id,documentId:row.document_id,generation:row.generation,state:row.state,blob:row.digest===null?null:{digest:row.digest,size:row.size!},errorCode:row.error_code,reservedBytes:row.reserved_bytes};}
 private async claim(job:ClaimedJob,documentId:string,slot:string,now:number){
  time(now);if(!(await this.queue.owns(job,now))||!(await this.db.prepare("SELECT 1 FROM worker_slots WHERE name='provider-source' AND token=? AND lease_until>?").get(slot,now)))throw new DocumentError('LEASE_LOST');
  const stored=(await this.db.prepare('SELECT kind,payload FROM jobs WHERE id=?').get(job.id)) as {kind:string;payload:string};let payload:any;try{payload=JSON.parse(stored.payload);}catch{invalid();}if(stored.kind!=='provider.pull'||job.kind!==stored.kind||!payload||Object.keys(payload).length!==1||payload.documentId!==documentId)invalid();
 }
 private async owned(id:string,job:ClaimedJob,now:number,live=true){const row=(await this.row(id));if(!row||row.lease_job_id!==job.id||row.lease_token!==job.token||row.lease_until<=now)throw new DocumentError('LEASE_LOST');(await this.claim(job,row.document_id,row.slot_token,now));if(live){const scope=(await ingressContext(this.db,row.document_id));if(scope.connection_id!==row.connection_id||scope.connection_revision!==row.connection_revision||scope.binding_generation!==row.binding_generation)throw new DocumentError('INGRESS_SCOPE_CHANGED');}return row;}
 /** Internal immutable facts for a trusted commit; never serialize this object to a client. */
 async prepared(id:string,job:ClaimedJob,now=this.clock()):Promise<IngressRow>{const row=(await this.owned(id,job,now));if(!['staged','conflict'].includes(row.state)||!row.digest)throw new DocumentError('INGRESS_NOT_READY');return {...row};}
 /** Private worker recovery metadata; never an HTTP document/byte capability. */
 async latest(documentId:string):Promise<IngressRow|undefined>{return (await this.db.prepare("SELECT * FROM provider_ingress_snapshots WHERE document_id=? ORDER BY generation DESC LIMIT 1").get(documentId)) as IngressRow|undefined;}
 async appliedForJob(job:ClaimedJob):Promise<IngressRow|undefined>{if(!(await this.queue.owns(job,this.clock())))throw new DocumentError('LEASE_LOST');return (await this.db.prepare("SELECT * FROM provider_ingress_snapshots WHERE lease_job_id=? AND document_id=? AND state='applied' ORDER BY generation DESC LIMIT 1").get(job.id,String(job.payload.documentId))) as IngressRow|undefined;}
 async resume(id:string,job:ClaimedJob,slotToken:string,now=this.clock(),cleanup=false):Promise<IngressSnapshot>{
  return (await transaction(this.db,async ()=>{
   const row=(await this.row(id));if(!row||['discarded','applied'].includes(row.state))throw new DocumentError('INGRESS_NOT_READY');(await this.claim(job,row.document_id,slotToken,now));
   const same=row.lease_job_id===job.id&&row.lease_token===job.token;
   if(!same&&row.lease_until>now&&(await this.queue.owns({id:row.lease_job_id,token:row.lease_token},now)))throw new DocumentError('INGRESS_BUSY');
   if(!cleanup&&['staged','conflict'].includes(row.state)){const scope=(await ingressContext(this.db,row.document_id));if(scope.connection_id!==row.connection_id||scope.connection_revision!==row.connection_revision||scope.binding_generation!==row.binding_generation)throw new DocumentError('INGRESS_SCOPE_CHANGED');}
   const state=row.state==='receiving'&&!same?'failed':row.state;
   (await this.db.prepare('UPDATE provider_ingress_snapshots SET state=?,error_code=?,lease_job_id=?,lease_token=?,slot_token=?,lease_until=?,updated_at=? WHERE id=?').run(state,state==='failed'?'INGRESS_INTERRUPTED':row.error_code,job.id,job.token,slotToken,now+30000,now,id));return this.result((await this.row(id))!);
  }));
 }

 async begin(value:IngressInput,now=this.clock()):Promise<IngressSnapshot>{
  const input={...value},sizing=input.sizingMode===undefined?'exact':input.sizingMode;time(now);if(!['exact','bounded'].includes(sizing))invalid();if(typeof input.documentId!=='string'||!input.documentId||input.documentId.length>128||typeof input.slotToken!=='string'||!input.slotToken||![input.connectionRevision,input.baseLocalRevision,input.baseProviderRevision].every(x=>Number.isSafeInteger(x)&&x>0)||!fingerprint(input.baseFingerprint)||!fingerprint(input.observedFingerprint)||!Number.isSafeInteger(input.declaredSize)||input.declaredSize<0||input.declaredSize>4*1024**3||!Number.isSafeInteger(input.observedAt)||input.observedAt<0)invalid();
  return (await transaction(this.db,async ()=>{(await this.claim(input.job,input.documentId,input.slotToken,now));const scope=(await ingressContext(this.db,input.documentId));if(scope.local_revision!==input.baseLocalRevision||scope.provider_revision!==input.baseProviderRevision||scope.fingerprint!==input.baseFingerprint||scope.connection_revision!==input.connectionRevision)throw new DocumentError('CONFLICT');
   const key=createHash('sha256').update(JSON.stringify([scope.connection_id,scope.connection_revision,scope.binding_generation,input.baseLocalRevision,input.baseProviderRevision,scope.digest,input.baseFingerprint,input.observedFingerprint,input.declaredSize,...(sizing==='bounded'?['bounded-v1']:[])])).digest('hex');
   const latest=(await this.db.prepare('SELECT * FROM provider_ingress_snapshots WHERE document_id=? ORDER BY generation DESC LIMIT 1').get(input.documentId)) as IngressRow|undefined;
   if(latest&&latest.source_key===key&&!['applied','discarded'].includes(latest.state)){
    const same=latest.lease_job_id===input.job.id&&latest.lease_token===input.job.token;if(!same&&latest.lease_until>now&&(await this.queue.owns({id:latest.lease_job_id,token:latest.lease_token},now)))throw new DocumentError('INGRESS_BUSY');
    const state=latest.state==='receiving'&&!same?'failed':latest.state;
    (await this.db.prepare('UPDATE provider_ingress_snapshots SET state=?,error_code=?,lease_job_id=?,lease_token=?,slot_token=?,lease_until=?,updated_at=? WHERE id=?').run(state,state==='failed'?'INGRESS_INTERRUPTED':latest.error_code,input.job.id,input.job.token,input.slotToken,now+30000,now,latest.id));return this.result((await this.row(latest.id))!);
   }
   const usage=(await this.db.prepare('SELECT pending_bytes FROM provider_ingress_usage WHERE id=1').get()) as {pending_bytes:number},count=(await this.db.prepare("SELECT COUNT(*) AS n FROM provider_ingress_snapshots WHERE state NOT IN ('applied','discarded')").get()) as {n:number},own=(await this.db.prepare("SELECT COUNT(*) AS n FROM provider_ingress_snapshots WHERE document_id=? AND state NOT IN ('applied','discarded')").get(input.documentId)) as {n:number};if(input.declaredSize>this.maxPending-usage.pending_bytes||count.n>=this.maxRecords||own.n>=15)throw new DocumentError('INGRESS_QUOTA');
   const id=randomUUID(),namespace=randomUUID(),generation=(latest?.generation??0)+1;
   (await this.db.prepare(`INSERT INTO provider_ingress_snapshots(id,document_id,generation,source_key,connection_id,connection_revision,binding_generation,base_local_revision,base_provider_revision,base_digest,base_fingerprint,observed_fingerprint,declared_size,observed_at,namespace_id,reserved_bytes,state,lease_job_id,lease_token,slot_token,lease_until,created_at,updated_at,sizing_mode) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?,?,?,?,?)`).run(id,input.documentId,generation,key,scope.connection_id,scope.connection_revision,scope.binding_generation,input.baseLocalRevision,input.baseProviderRevision,scope.digest,input.baseFingerprint,input.observedFingerprint,input.declaredSize,input.observedAt,namespace,input.declaredSize,input.job.id,input.job.token,input.slotToken,now+30000,now,now,sizing));return this.result((await this.row(id))!);
  }));
 }
 private async event(row:IngressRow,now:number){(await this.db.prepare("INSERT INTO events(kind,document_id,payload,created_at) VALUES('provider.ingress',?,'{}',?)").run(row.document_id,now));}
 async renew(id:string,job:ClaimedJob,now:number){(await transaction(this.db,async ()=>{const row=(await this.owned(id,job,now));if(!(await this.queue.renew(job,now,30000)))throw new DocumentError('LEASE_LOST');if(!(await this.db.prepare("UPDATE worker_slots SET lease_until=? WHERE name='provider-source' AND token=? AND lease_until>?").run(now+30000,row.slot_token,now)).changes)throw new DocumentError('LEASE_LOST');(await this.db.prepare('UPDATE provider_ingress_snapshots SET lease_until=?,updated_at=? WHERE id=?').run(now+30000,now,id));}));}
 async receive(id:string,job:ClaimedJob,source:AsyncIterable<Uint8Array>,options:{signal?:AbortSignal}={}):Promise<IngressSnapshot>{
  const now=this.clock(),initial=(await transaction(this.db,async ()=>{const row=(await this.owned(id,job,now));if(row.state!=='pending')throw new DocumentError('INGRESS_NOT_PENDING');(await this.db.prepare("UPDATE provider_ingress_snapshots SET state='receiving',updated_at=? WHERE id=?").run(now,id));return row;}));
  const controller=new AbortController(),signal=options.signal?AbortSignal.any([controller.signal,options.signal]):controller.signal;let renewAt=now+10000;
  const check=async ()=>{signal.throwIfAborted();const at=this.clock(),row=(await this.owned(id,job,at));if(row.state!=='receiving')throw new DocumentError('INGRESS_NOT_RECEIVING');if(at>=renewAt){(await this.renew(id,job,at));renewAt=at+10000;}};
  const timer=setInterval(async ()=>{try{(await check());}catch(error){controller.abort(error);}},250);
  try{(await check());const target=await this.store.uploadStore(initial.namespace_id);(await check());async function* guarded(){for await(const chunk of source){(await check());if(!(chunk instanceof Uint8Array))throw new DocumentError('PROVIDER_SOURCE_CHANGED');for(let offset=0;offset<chunk.byteLength;offset+=65536){(await check());yield chunk.subarray(offset,offset+65536);}}(await check());}const blob=await target.put((await guarded()),{maxBytes:initial.declared_size,signal});(await check());return await this.stage(id,job,blob,this.clock(),signal);}
  catch(error){const provider=error instanceof ProviderError&&['PROVIDER_SOURCE_CHANGED','PROVIDER_CONFLICT','PROVIDER_CONFIG_CHANGED','PROVIDER_EXPORT_LIMIT','PROVIDER_UNAVAILABLE','ACCESS_DENIED'].includes(error.code),reason=error instanceof BlobTooLargeError?'PROVIDER_SOURCE_CHANGED':error instanceof DocumentError||provider?error.code:'INGRESS_INTERRUPTED';try{(await transaction(this.db,async ()=>{const row=(await this.owned(id,job,this.clock(),false));if(row.state==='receiving'){(await this.db.prepare("UPDATE provider_ingress_snapshots SET state='failed',error_code=?,updated_at=? WHERE id=?").run(['PROVIDER_SOURCE_CHANGED','PROVIDER_CONFLICT','PROVIDER_CONFIG_CHANGED','PROVIDER_EXPORT_LIMIT','PROVIDER_UNAVAILABLE','ACCESS_DENIED','INGRESS_SCOPE_CHANGED'].includes(reason)?reason:'INGRESS_INTERRUPTED',this.clock(),id));(await this.event(row,this.clock()));}}));}catch{/* A superseded reader cannot alter the new owner's receipt. */}throw error instanceof DocumentError||provider?error:new DocumentError(reason);}
  finally{clearInterval(timer);}
 }
 async stage(id:string,job:ClaimedJob,value:BlobRef,now=this.clock(),signal?:AbortSignal):Promise<IngressSnapshot>{
  const blob={...value},row=(await this.owned(id,job,now));if(row.state!=='receiving'||!/^([a-f0-9]{64})$/.test(blob.digest)||!Number.isSafeInteger(blob.size)||blob.size<0||blob.size>row.declared_size||row.sizing_mode==='exact'&&blob.size!==row.declared_size)throw new DocumentError('PROVIDER_SOURCE_CHANGED');const target=await this.store.existingUploadStore(row.namespace_id);if(!target||!await target.verify(blob,signal))throw new DocumentError('PROVIDER_SOURCE_CHANGED');
  signal?.throwIfAborted();return (await transaction(this.db,async ()=>{const current=(await this.owned(id,job,this.clock()));if(current.state!=='receiving')throw new DocumentError('INGRESS_NOT_RECEIVING');const reason=(await ingressGuard(this.db,current,this.clock()));(await this.db.prepare('UPDATE provider_ingress_snapshots SET state=?,digest=?,size=?,error_code=?,updated_at=? WHERE id=?').run(reason?'conflict':'staged',blob.digest,blob.size,reason,this.clock(),id));(await this.event(current,this.clock()));return this.result((await this.row(id))!);}));
 }

 async park(id:string,job:ClaimedJob,code:'PROVIDER_CONFLICT'|'PROVIDER_SOURCE_CHANGED',now=this.clock()):Promise<void>{
  if(!['PROVIDER_CONFLICT','PROVIDER_SOURCE_CHANGED'].includes(code))invalid();
  (await transaction(this.db,async ()=>{const row=(await this.prepared(id,job,now));(await this.db.prepare("UPDATE provider_ingress_snapshots SET state='conflict',error_code=?,updated_at=? WHERE id=?").run(code,now,id));(await this.event(row,now));}));
 }

 /** Trusted background acceptance only. Replays return the permanent receipt without new IO. */
 async commit(id:string,job:ClaimedJob,options:{signal?:AbortSignal;converterVersion?:string;authorize?:()=>void|Promise<unknown>}={}):Promise<IngressReceipt>{
  const prior=(await this.row(id));
  if(prior?.state==='applied'&&prior.lease_job_id===job.id&&prior.lease_token===job.token)return JSON.parse(prior.receipt!) as IngressReceipt;
  const initial=(await this.prepared(id,job)),converterVersion=options.converterVersion??'preview-v2';
  if(!converterVersion||converterVersion.length>128)invalid();
  const controller=new AbortController(),signal=options.signal?AbortSignal.any([controller.signal,options.signal]):controller.signal;let renewAt=this.clock()+10000;
  const check=async ()=>{signal.throwIfAborted();(await options.authorize?.());(await this.prepared(id,job));const at=this.clock();if(at>=renewAt){(await this.renew(id,job,at));renewAt=at+10000;}};
  const timer=setInterval(async ()=>{try{(await check());}catch(error){controller.abort(error);}},250);
  try{
   (await check());const source=await this.store.existingUploadStore(initial.namespace_id);(await check());if(!source)throw new DocumentError('PROVIDER_SOURCE_CHANGED');
   await this.store.adopt(source,{digest:initial.digest!,size:initial.size!},{signal});(await check());
   const result=(await transaction(this.db,async ()=>{(await check());return (await commitIngressSnapshot(this.db,(await this.prepared(id,job)),this.clock(),converterVersion));}));
   if('error' in result)throw new DocumentError(result.error);return result;
  }finally{clearInterval(timer);}
 }
 /** Applied source bytes already have their own durable global link; only its private duplicate is removed. */
 async cleanupApplied(id:string,job:ClaimedJob,slotToken?:string):Promise<void>{
  const row=(await this.row(id));if(!row||row.state!=='applied')throw new DocumentError('LEASE_LOST');
  if(slotToken!==undefined)(await this.claim(job,row.document_id,slotToken,this.clock()));else if(row.lease_job_id!==job.id||row.lease_token!==job.token)throw new DocumentError('LEASE_LOST');
  await this.store.removeUpload(row.namespace_id);
  (await transaction(this.db,async ()=>{const current=(await this.row(id));if(!current||current.state!=='applied'||current.receipt!==row.receipt)throw new DocumentError('CONFLICT');(await this.db.prepare('UPDATE provider_ingress_snapshots SET reserved_bytes=0 WHERE id=?').run(id));}));
 }

 async discard(id:string,job:ClaimedJob):Promise<IngressSnapshot>{
  const row=(await transaction(this.db,async ()=>{const current=(await this.owned(id,job,this.clock(),false));if(current.state==='applied')throw new DocumentError('CONFLICT');if(current.state!=='discarded')(await this.db.prepare("UPDATE provider_ingress_snapshots SET state='discarding',updated_at=? WHERE id=?").run(this.clock(),id));return current;}));if(row.state==='discarded')return this.result(row);
  await this.store.removeUpload(row.namespace_id);return (await transaction(this.db,async ()=>{const current=(await this.owned(id,job,this.clock(),false));if(current.state!=='discarding')throw new DocumentError('CONFLICT');(await this.db.prepare("UPDATE provider_ingress_snapshots SET state='discarded',reserved_bytes=0,error_code=NULL,updated_at=? WHERE id=?").run(this.clock(),id));(await this.event(current,this.clock()));return this.result((await this.row(id))!);}));
 }
}
