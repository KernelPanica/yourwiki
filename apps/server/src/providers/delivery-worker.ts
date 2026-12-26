import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {transaction,type Database} from '../database.ts';
import {JobQueue} from '../jobs.ts';
import type {BlobStore} from '../storage/blobs.ts';
import {DeliveryAttempts,type DeliveryAttempt} from './delivery-attempts.ts';
import {CredentialVault,type AdapterConnection} from './credential-vault.ts';
import {ProviderError,safeProviderError,type ProviderAdapter} from './adapter.ts';
export type AdapterResolver=(connection:AdapterConnection)=>Promise<ProviderAdapter>;
export type DeliveryResult='idle'|'superseded'|'confirmed'|'unknown'|'retryable'|'conflict'|'blocked'|'deferred'|'interrupted';
/** Dedicated one-slot process; HTTP and preview jobs never perform provider IO. */
export class DeliveryWorker {
 private db:Database;private store:BlobStore;private vault:CredentialVault;private resolve:AdapterResolver;private clock:()=>number;private queue:JobQueue;private attempts:DeliveryAttempts;private busy=false;
 constructor(db:Database,store:BlobStore,vault:CredentialVault,resolve:AdapterResolver,options:{clock?:()=>number}={}){
  if(!vault.belongsToDatabase(db))throw new Error('Provider vault requires the worker database');this.db=db;this.store=store;this.vault=vault;this.resolve=resolve;this.clock=options.clock??Date.now;this.queue=new JobQueue(db);this.attempts=new DeliveryAttempts(db);
 }
 private async *source(attempt:DeliveryAttempt,check:()=>void|Promise<unknown>,signal:AbortSignal){
  (await check());const stream=await this.store.read(attempt.digest).catch(()=>{throw new ProviderError('PROVIDER_SOURCE_CHANGED');});const abort=()=>stream.destroy(new ProviderError('PROVIDER_CANCELLED'));signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
  try{let size=0;const hash=createHash('sha256');for await(const chunk of stream){(await check());if(!(chunk instanceof Uint8Array)||size+chunk.byteLength>attempt.size)throw new ProviderError('PROVIDER_SOURCE_CHANGED');size+=chunk.byteLength;hash.update(chunk);yield chunk;}(await check());if(size!==attempt.size||hash.digest('hex')!==attempt.digest)throw new ProviderError('PROVIDER_SOURCE_CHANGED');}catch(error){const safe=safeProviderError(error);throw safe.code==='PROVIDER_UNAVAILABLE'?new ProviderError('PROVIDER_SOURCE_CHANGED'):safe;}finally{signal.removeEventListener('abort',abort);stream.destroy();}
 }
 async runOnce(signal?:AbortSignal):Promise<DeliveryResult>{
  if(this.busy)throw new Error('Provider worker is already running');if(signal?.aborted)return 'interrupted';
  // Maintenance is work too: do not skip recovery merely because the queue is empty.
  if((await this.db.prepare("SELECT 1 FROM worker_slots WHERE name='provider-source' AND lease_until>?").get(this.clock()))||(!(await this.queue.hasPending(this.clock(),['provider.deliver','provider.reconcile']))&&!(await this.db.prepare("SELECT 1 FROM provider_delivery_attempts a JOIN jobs j ON j.id=a.lease_job_id WHERE a.state IN ('prepared','writing','unknown') AND NOT EXISTS(SELECT 1 FROM jobs recovery WHERE recovery.kind='provider.reconcile' AND recovery.dedupe_key=a.id) AND a.lease_until<=? AND j.attempts>=j.max_attempts AND (j.state IN ('failed','queued') OR (j.state='running' AND j.lease_until<=?)) LIMIT 1").get(this.clock(),this.clock()))))return 'idle';
  const slot=randomUUID(),job=(await transaction(this.db,async ()=>{const now=this.clock();if((await this.db.prepare("SELECT 1 FROM worker_slots WHERE name='provider-source' AND lease_until>?").get(now)))return null;(await this.attempts.recoverExhausted(now));const claim=(await this.queue.claim(now,30000,['provider.deliver','provider.reconcile']));if(claim)(await this.db.prepare("INSERT INTO worker_slots VALUES('provider-source',?,?) ON CONFLICT(name) DO UPDATE SET token=excluded.token,lease_until=excluded.lease_until").run(slot,now+30000));return claim;}));
  if(!job)return 'idle';this.busy=true;const controller=new AbortController(),abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  let attempt:DeliveryAttempt|null=null,adapter:ProviderAdapter|undefined,writing=false,dispatched=false,heartbeat:Awaited<ReturnType<typeof setInterval>>|undefined;
  const check=async ()=>{if(controller.signal.aborted)throw new ProviderError('PROVIDER_CANCELLED');const now=this.clock();if(!(await this.db.prepare("SELECT 1 FROM worker_slots WHERE name='provider-source' AND token=? AND lease_until>?").get(slot,now)))throw new ProviderError('LEASE_LOST');if(attempt)(await this.attempts.check(attempt,now));};
  try{
   attempt=(await this.attempts.acquire(job,this.clock()));if(!attempt)return 'superseded';if(attempt.state==='blocked')return 'blocked';
   heartbeat=setInterval(async ()=>{try{(await transaction(this.db,async ()=>{(await check());(await this.attempts.renew(attempt!,this.clock()));const now=this.clock();if(!(await this.db.prepare("UPDATE worker_slots SET lease_until=? WHERE name='provider-source' AND token=? AND lease_until>?").run(now+30000,slot,now)).changes)throw new ProviderError('LEASE_LOST');}));}catch{abort();}},10000);
   (await check());const connection=(await this.vault.forAttempt(attempt));adapter=await this.resolve(connection);(await check());
   // Always authenticate actual immutable source bytes, never a cached existence flag.
   for await(const _ of (await this.source(attempt,check,controller.signal))){}
   if(attempt.state==='unknown'){
    await adapter.retire({operationId:attempt.id,reference:connection.reference,signal:controller.signal});(await check());const remote=await adapter.read(connection.reference,{signal:controller.signal,check});if(remote.size===null)throw new ProviderError('PROVIDER_SOURCE_CHANGED');let size=0;const hash=createHash('sha256');for await(const chunk of remote.bytes){(await check());if(!(chunk instanceof Uint8Array)||size+chunk.byteLength>4*1024**3)throw new ProviderError('PROVIDER_SOURCE_CHANGED');size+=chunk.byteLength;hash.update(chunk);}(await check());const digest=hash.digest('hex');if(size!==remote.size)throw new ProviderError('PROVIDER_SOURCE_CHANGED');
    if(digest===attempt.digest&&size===attempt.size){(await this.attempts.confirm(attempt,{fingerprint:remote.fingerprint,digest,size},this.clock()));return 'confirmed';}
    const state=remote.fingerprint===attempt.baseline?'retryable':'conflict';(await this.attempts.settle(attempt,state,state==='retryable'?'PROVIDER_UNAVAILABLE':'PROVIDER_CONFLICT',this.clock()));return state;
   }
   (await this.attempts.markWriting(attempt,this.clock()));writing=true;dispatched=true;
   const receipt=await adapter.replace({operationId:attempt.id,reference:connection.reference,baseline:attempt.baseline,target:{digest:attempt.digest,size:attempt.size},source:(await this.source(attempt,check,controller.signal)),signal:controller.signal,check});
   (await check());(await this.attempts.confirm(attempt,receipt,this.clock()));return 'confirmed';
  }catch(error){
   const safe=safeProviderError(error),now=this.clock();
   if(!(await this.queue.owns(job,now)))return 'interrupted';
   if(!attempt){const raw=(error as any)?.code;if(raw==='PROVIDER_BUSY')(await this.queue.fail(job,'PROVIDER_UNAVAILABLE',now,1000));else (await this.queue.reject(job,safe.code,now));return 'deferred';}
   try{
    const unknown=attempt.state==='unknown'||writing&&dispatched&&(!(error instanceof ProviderError)||error.outcome==='unknown');
    // Unknown delivery does not erase a verified external-version mismatch.
    // Keep read-back mandatory while exposing the conflict to open editors.
    if(unknown){(await this.attempts.settle(attempt,'unknown',safe.code==='PROVIDER_CONFLICT'?'PROVIDER_CONFLICT':'PROVIDER_UNKNOWN',now));return 'unknown';}
    if(!writing&&safe.code==='PROVIDER_UNAVAILABLE'){(await this.attempts.reschedulePrepared(attempt,now));return 'deferred';}
    const state=safe.code==='PROVIDER_CONFLICT'?'conflict':writing&&['PROVIDER_UNAVAILABLE','PROVIDER_CANCELLED'].includes(safe.code)?'retryable':'blocked';
    const code=state==='conflict'?'PROVIDER_CONFLICT':state==='retryable'?'PROVIDER_UNAVAILABLE':['SOURCE_SAVE_UNSUPPORTED','ACCESS_DENIED','PROVIDER_CONFIG_CHANGED','PROVIDER_SOURCE_CHANGED'].includes(safe.code)?safe.code:'PROVIDER_SOURCE_CHANGED';(await this.attempts.settle(attempt,state,code,now));return state;
   }catch{return 'interrupted';}
  }finally{
   if(heartbeat)clearInterval(heartbeat);signal?.removeEventListener('abort',abort);if(adapter)try{await adapter.close();}catch{}(await this.db.prepare("DELETE FROM worker_slots WHERE name='provider-source' AND token=?").run(slot));this.busy=false;
  }
 }
 async run(signal:AbortSignal){while(!signal.aborted){const result=await this.runOnce(signal);if(result==='idle')try{await delay(250,undefined,{signal});}catch{if(!signal.aborted)throw new Error('Provider polling failed');}}}
}
