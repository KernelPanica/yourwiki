import {setTimeout as sleep} from 'node:timers/promises';
import {lstat,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {BlobStore} from './blobs.ts';
import {RcloneOriginalStore,originalDigests} from './rclone-originals.ts';
// Never log arbitrary provider/database messages: they may contain private paths
// or configuration. Keep counters bounded to known operational failure codes.
const failureCodes=new Set(['CORRUPT_LOCAL_COPY','LOCAL_COPY_CHANGED','PROVIDER_SOURCE_CHANGED','PROVIDER_CONFIG_CHANGED','PROVIDER_UNAVAILABLE','PROVIDER_CONFLICT','PROVIDER_CANCELLED','PROVIDER_INVALID_REFERENCE','PROVIDER_EXPORT_LIMIT','INVALID_REMOTE_STORAGE_REFERENCE','EACCES','EPERM','EIO','ENOSPC','EROFS','EMFILE','ENFILE','SQLITE_BUSY','SQLITE_LOCKED','SQLITE_CORRUPT','SQLITE_IOERR','55P03','40001','40P01']);
function failureCode(error:unknown){
 const value=error as {code?:unknown;message?:unknown}|null;
 for(const code of [value?.code,value?.message])if(typeof code==='string'&&failureCodes.has(code))return code;
 return 'VERIFICATION_FAILED';
}
/** Low-memory maintenance. Receipts are checked again after hashing, and failures
 * preserve the local outbox. There is no remote delete/copy operation here. */
export class OriginalCacheWorker{
 private cursor=0;private due=0;private root:string;private database:string;private store:BlobStore;
 constructor(database:string,root:string,store:BlobStore){this.database=database;this.root=root;this.store=store;}
 async runOnce(signal?:AbortSignal){
  if(!(this.store instanceof RcloneOriginalStore)||Date.now()<this.due||signal?.aborted)return 'idle';
  this.due=Date.now()+30000;
  try{for(const file of await readdir(join(this.root,'read-cache'))){if(!/^[a-f0-9]{64}$/.test(file)&&!/^[-a-f0-9]+\.part$/.test(file))continue;const path=join(this.root,'read-cache',file);if((await lstat(path)).mtimeMs<Date.now()-300000)await rm(path,{force:true});}}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')console.warn('PROCESSING_CACHE_CLEANUP_DEFERRED');}
  // Retained Office destinations absent from the scan cannot authorize cache eviction.
  const digests=(await originalDigests(this.database,true)),deadline=Date.now()+10000,errors:Record<string,number>={};let removed=0,bytes=0,examined=0,visited=0,failed=0;
  while(visited<digests.length&&examined<16&&Date.now()<deadline&&!signal?.aborted){
   const value=digests[this.cursor++%digests.length];visited++;
   try{await lstat(join(this.root,'blobs',value.slice(0,2),value.slice(2)));examined++;const size=await this.store.evictConfirmed(value);if(size){removed++;bytes+=size;}}
   catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT'){failed++;const code=failureCode(error);errors[code]=(errors[code]??0)+1;}}
  }
  if(removed||failed)console.info(JSON.stringify({originalCache:{removed,bytes,failed,...(failed?{errors}:{})}}));
  return removed?'worked':'idle';
 }
 async run(signal:AbortSignal){while(!signal.aborted){await this.runOnce(signal);try{await sleep(1000,undefined,{signal});}catch{}}}
}
