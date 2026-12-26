import {createReadStream} from 'node:fs';
import {open,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {ProviderError,safeProviderError,type ProviderAdapter,type ProviderRead,type ProviderCheck,type ReplaceSource} from '../providers/adapter.ts';
import {RcloneClient,rclonePath,rcloneFingerprint,rcloneNativeFormat,type RcloneRuntime,type RcloneEntry} from './client.ts';
export type RcloneSource={duplicate?:boolean;runtime:RcloneRuntime;reference:string;path:string;parentId?:string;maxBytes?:number;probe?:()=>Promise<{fingerprint:string;checkedAt:number}|null>;check:()=>void|Promise<unknown>;record?:(metadata:unknown)=>void|Promise<unknown>};
/** Uses mounted bytes for reads, verified complete local staging + rclone for replacements.
 * rclone has no remote If-Match primitive: fresh preflight detects stale baselines,
 * but cannot close the cross-service race between that check and upload. */
export class RcloneDriveAdapter implements ProviderAdapter{
 private client:Pick<RcloneClient,'check'|'stat'|'upload'>&Partial<Pick<RcloneClient,'refresh'|'exportNative'|'latestFile'|'command'>>;private source:RcloneSource;private stopped=false;
 constructor(source:RcloneSource,client?:Pick<RcloneClient,'check'|'stat'|'upload'>&Partial<Pick<RcloneClient,'refresh'|'exportNative'|'latestFile'|'command'>>){this.source=source;rclonePath(source.path);this.client=client??new RcloneClient(source.runtime,source.parentId?new Map([[source.path.includes('/')?source.path.slice(0,source.path.lastIndexOf('/')):'',source.parentId]]):undefined);}
 private async check(scope:ProviderCheck){if(this.stopped||scope.signal?.aborted)throw new ProviderError('PROVIDER_CANCELLED');(await this.source.check());await scope.check();this.client.check();}
 private async metadata(reference:string,scope:ProviderCheck){await this.check(scope);if(reference!==this.source.reference)throw new ProviderError('PROVIDER_INVALID_REFERENCE');const e=this.source.duplicate?await this.latest(scope):await this.client.stat(this.source.path,scope);if(e.ID!==reference||e.IsDir)throw new ProviderError('PROVIDER_SOURCE_CHANGED');return e;}
 async changed(reference:string,baseline:string,scope:ProviderCheck){await this.check(scope);if(reference!==this.source.reference)throw new ProviderError('PROVIDER_INVALID_REFERENCE');const probe=await this.source.probe?.();if(probe&&probe.checkedAt<=Date.now()&&Date.now()-probe.checkedAt<=60000)return probe.fingerprint!==baseline;return rcloneFingerprint(await this.metadata(reference,scope))!==baseline;}
 async read(reference:string,scope:ProviderCheck):Promise<ProviderRead>{
  return (await this.readVerified(reference,await this.metadata(reference,scope),scope));
 }
 /** A fresh recursive listing supplies the first observation for a new binary.
  * The mounted bytes and a separate final stat must still match it. */
 async readFromCatalogue(entry:RcloneEntry,scope:ProviderCheck):Promise<ProviderRead>{
  await this.check(scope);
  if(entry.ID!==this.source.reference||entry.Path!==this.source.path||entry.IsDir||entry.Size<0||entry.MimeType.startsWith('application/vnd.google-apps.'))throw new ProviderError('PROVIDER_INVALID_REFERENCE');
  return (await this.readVerified(entry.ID,entry,scope));
 }
 private async latest(scope:ProviderCheck){
  if(!this.client.latestFile)throw new ProviderError('PROVIDER_UNAVAILABLE');
  return (await this.client.latestFile(this.source.path,scope));
 }
 private async *copySelected(entry:RcloneEntry,scope:ProviderCheck){
  if(!this.client.command||!/^[-\w]{1,256}$/.test(entry.ID))throw new ProviderError('PROVIDER_INVALID_REFERENCE');
  const root=this.source.runtime.staging;
  await mkdir(root,{recursive:true,mode:0o700});
  const file=join(root,randomUUID()+'.part');
  try{
   await this.client.command(['backend','copyid','drive:',entry.ID,file,'--immutable','--buffer-size','1M','--multi-thread-streams','0','--max-transfer',String(Math.max(1,entry.Size+1))],scope,180000);
   yield* createReadStream(file,{signal:scope.signal});
  }finally{await rm(file,{force:true});}
 }
 private async readVerified(reference:string,before:RcloneEntry,scope:ProviderCheck):Promise<ProviderRead>{if(!before.ShadowedIds&&!rcloneNativeFormat(before))await this.client.refresh?.(this.source.path,scope);const fingerprint=rcloneFingerprint(before),native=!!rcloneNativeFormat(before),limit=Math.min(this.source.maxBytes??4*1024**3,4*1024**3),self=this;async function* bytes(){if(before.ShadowedIds&&before.Size>limit)throw new ProviderError('PROVIDER_EXPORT_LIMIT');const stream=before.ShadowedIds?self.copySelected(before,scope):native?(self.client.exportNative?.(self.source.path,limit,scope)??(()=>{throw new ProviderError('PROVIDER_UNAVAILABLE');})()):createReadStream(join(self.source.runtime.mount,self.source.path)),hash=createHash('md5');let size=0;const prefix=new Uint8Array(4);let prefixSize=0;const abort=()=>{if('destroy' in stream)stream.destroy(new ProviderError('PROVIDER_CANCELLED'));};scope.signal?.addEventListener('abort',abort,{once:true});try{for await(const chunk of stream){await self.check(scope);size+=chunk.length;if(native&&prefixSize<4){const part=chunk.subarray(0,4-prefixSize);prefix.set(part,prefixSize);prefixSize+=part.length;}if(size>(native?limit:before.Size))throw new ProviderError(native?'PROVIDER_EXPORT_LIMIT':'PROVIDER_CONFLICT');if(!native)hash.update(chunk);yield chunk;}if(native&&(size<22||prefix[0]!==0x50||prefix[1]!==0x4b||prefix[2]!==3||prefix[3]!==4))throw new ProviderError('PROVIDER_SOURCE_CHANGED');if(!native&&(size!==before.Size||hash.digest('hex')!==before.Hashes.md5.toLowerCase())||rcloneFingerprint(before.ShadowedIds?await self.latest(scope):await self.metadata(reference,scope))!==fingerprint)throw new ProviderError('PROVIDER_CONFLICT');}finally{scope.signal?.removeEventListener('abort',abort);if('destroy' in stream)stream.destroy();}}return native?{fingerprint,size:null,maxSize:limit,bytes:(await bytes())}:{fingerprint,size:before.Size,bytes:(await bytes())};}
 async replace(input:ReplaceSource){let dispatched=false;await this.check(input);if(this.source.duplicate||input.baseline.startsWith('["rclone-drive-native-v1",'))throw new ProviderError('SOURCE_SAVE_UNSUPPORTED');const runtime=this.source.runtime;await mkdir(runtime.staging,{recursive:true,mode:0o700});const temporary=join(runtime.staging,randomUUID()+'.part');try{if(!Number.isSafeInteger(input.target.size)||input.target.size<0||input.target.size>4*1024**3||!/^[a-f0-9]{64}$/.test(input.target.digest))throw new ProviderError('PROVIDER_EXPORT_LIMIT');const file=await open(temporary,'wx',0o600),sha=createHash('sha256'),md5=createHash('md5');let size=0;try{for await(const chunk of input.source){await this.check(input);if(!(chunk instanceof Uint8Array)||(size+=chunk.length)>input.target.size)throw new ProviderError('PROVIDER_SOURCE_CHANGED');sha.update(chunk);md5.update(chunk);await file.writeFile(chunk);}if(size!==input.target.size||sha.digest('hex')!==input.target.digest)throw new ProviderError('PROVIDER_SOURCE_CHANGED');await file.sync();}finally{await file.close();}const expectedMd5=md5.digest('hex'),before=await this.metadata(input.reference,input);if(before.ShadowedIds||rcloneNativeFormat(before))throw new ProviderError('SOURCE_SAVE_UNSUPPORTED');if(rcloneFingerprint(before)!==input.baseline)throw new ProviderError('PROVIDER_CONFLICT');await this.check(input);dispatched=true;const after=await this.client.upload(temporary,this.source.path,input);if(after.ID!==input.reference||after.Size!==size||after.Hashes.md5.toLowerCase()!==expectedMd5)throw new ProviderError('PROVIDER_CONFLICT','unknown');const verified=await this.metadata(input.reference,input);if(rcloneFingerprint(verified)!==rcloneFingerprint(after))throw new ProviderError('PROVIDER_CONFLICT','unknown');await this.check(input);(await this.source.record?.(verified));return {fingerprint:rcloneFingerprint(verified),digest:input.target.digest,size};}catch(error){throw safeProviderError(error,dispatched);}finally{await rm(temporary,{force:true});}}
 async retire(_input:{reference:string;operationId:string;signal?:AbortSignal}){/* Local staging is removed before returning; no remote temporary original. */}
 async close(){this.stopped=true;}
}
