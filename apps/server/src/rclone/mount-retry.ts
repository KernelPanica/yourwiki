import {open,stat} from 'node:fs/promises';
import {redactRcloneFailure} from './failure-detail.ts';
export type MountFailureKind='unavailable'|'reauthorization';
/** Never log the raw tail: classification must precede credential redaction. */
export async function logPosition(path:string){try{return(await stat(path)).size;}catch{return 0;}}
export async function mountFailure(stderr:string,path:string,attemptOffset:number,secrets:unknown[]){
 let raw='';try{const file=await open(path,'r');try{const size=(await file.stat()).size,start=Math.max(size<attemptOffset?0:attemptOffset,size-8192),buffer=Buffer.alloc(Math.max(0,size-start)),{bytesRead}=await file.read(buffer,0,buffer.length,start);raw=buffer.subarray(0,bytesRead).toString();}finally{await file.close();}}catch{}
 const kind:MountFailureKind=/invalid_grant|invalid_client|unauthorized_client/i.test(stderr+'\n'+raw)?'reauthorization':'unavailable';
 return {kind,detail:redactRcloneFailure(stderr,secrets),logDetail:redactRcloneFailure(raw,secrets)};
}
/** Permanent OAuth rejection never retries the same authorization; poll its identity only. */
export class MountRetry{
 private identity:string|undefined;private attempts=0;private due=0;private blocked=false;
 private observe(identity:string){if(identity!==this.identity){this.identity=identity;this.attempts=0;this.due=0;this.blocked=false;}}
 allowed(identity:string,now=Date.now()){this.observe(identity);return !this.blocked&&now>=this.due;}
 failed(identity:string,kind:MountFailureKind,now=Date.now()){this.observe(identity);this.attempts++;this.blocked=kind==='reauthorization';this.due=now+Math.min(300000,30000*2**Math.min(this.attempts-1,4));}
 healthy(identity:string){this.observe(identity);this.attempts=0;this.due=0;this.blocked=false;}
 delay(now=Date.now()){return this.blocked?5000:Math.max(1,Math.min(5000,this.due-now));}
}
