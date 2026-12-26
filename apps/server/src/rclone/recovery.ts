import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {request} from 'node:http';
import {dirname,join} from 'node:path';
import {access} from 'node:fs/promises';
import {transaction,type Database} from '../database.ts';
import {assertRcloneMounted} from '../providers/rclone-mount-guard.ts';
import type {RcloneRuntime} from './client.ts';
export type ProbeResult='healthy'|'unavailable'|'reauthorization';
export function classifyProbeFailure(stderr:string):ProbeResult{return /invalid_grant|invalid_client|unauthorized_client/i.test(stderr)?'reauthorization':'unavailable';}
/** Bounded authenticated root metadata read. Never retain metadata or emit stderr. */
export async function probeRclone(runtime:RcloneRuntime,signal?:AbortSignal,mountCheck:(path:string)=>unknown=assertRcloneMounted):Promise<ProbeResult>{
 const bounded=AbortSignal.any([AbortSignal.timeout(15000),...(signal?[signal]:[])]);
 try{
  mountCheck(runtime.mount);await access(runtime.config);
  await new Promise<void>((resolve,reject)=>{const req=request({socketPath:join(dirname(runtime.config),'control.sock'),path:'/core/version',method:'POST',headers:{'content-type':'application/json'},signal:bounded,timeout:2500},res=>{res.resume();res.once('end',()=>res.statusCode===200?resolve():reject(Error('RC_UNAVAILABLE')));res.once('error',reject);});req.once('timeout',()=>req.destroy(Error('RC_TIMEOUT')));req.once('error',reject);req.end('{}');});
  return await new Promise<ProbeResult>(resolve=>execFile(runtime.binary,['lsjson','drive:','--stat','--config',runtime.config,'--retries','1','--low-level-retries','1','--contimeout','5s','--timeout','10s'],{signal:bounded,timeout:12000,killSignal:'SIGKILL',maxBuffer:65536,encoding:'utf8'},(error,_stdout,stderr)=>resolve(error?classifyProbeFailure(stderr):'healthy')));
 }catch{return 'unavailable';}
}
type Input={id:string;identity:string;currentIdentity:()=>Promise<string|null>;probe:()=>Promise<ProbeResult>;restart:(check:()=>void|Promise<unknown>)=>Promise<void>;mounted:()=>boolean};
type State={identity:string;due:number;failures:number;healthy?:boolean;token?:string;deadline?:number;renew?:Awaited<ReturnType<typeof setInterval>>};
/** Only this supervisor repairs transport. Source journals and OAuth credentials remain authoritative. */
export class RcloneRecovery{
 private db:Database;private clock:()=>number;private log:(value:unknown)=>void|Promise<unknown>;private states=new Map<string,State>();private busy=new Set<string>();private closed=false;
 constructor(db:Database,options:{clock?:()=>number;log?:(value:unknown)=>void|Promise<unknown>}={}){this.db=db;this.clock=options.clock??Date.now;this.log=options.log??(value=>console.info(JSON.stringify(value)));}
 private names(id:string){return ['provider-source','rclone-recovery:'+id];}
 private async release(id:string,s:State){if(s.renew)clearInterval(s.renew);s.renew=undefined;if(s.token)for(const name of this.names(id))(await this.db.prepare('DELETE FROM worker_slots WHERE name=? AND token=?').run(name,s.token));s.token=undefined;s.deadline=undefined;}
 private owns(id:string,s:State){return !!s.token&&this.names(id).every(async name=>!!(await this.db.prepare('SELECT 1 FROM worker_slots WHERE name=? AND token=? AND lease_until>?').get(name,s.token,this.clock())));}
 private async acquire(id:string,s:State){const token=randomUUID(),now=this.clock();const won=(await transaction(this.db,async ()=>{if(this.names(id).some(async name=>(await this.db.prepare('SELECT 1 FROM worker_slots WHERE name=? AND lease_until>?').get(name,now))))return false;for(const name of this.names(id))(await this.db.prepare('INSERT INTO worker_slots VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET token=excluded.token,lease_until=excluded.lease_until').run(name,token,now+30000));return true;}));if(!won)return false;s.token=token;s.renew=setInterval(async ()=>{try{(await transaction(this.db,async ()=>{if(!this.owns(id,s))throw Error('LEASE_LOST');for(const name of this.names(id))(await this.db.prepare('UPDATE worker_slots SET lease_until=? WHERE name=? AND token=?').run(this.clock()+30000,name,token));}));}catch{(await this.release(id,s));}},5000);s.renew.unref();return true;}
 private async failed(id:string,s:State,permanent=false){(await this.release(id,s));s.healthy=false;s.failures++;s.due=this.clock()+(permanent?300000:Math.min(300000,30000*2**Math.min(s.failures-1,4)));(await this.db.prepare('UPDATE rclone_drive_mounts SET error_code=? WHERE connection_id=?').run(permanent?'ACCESS_DENIED':'PROVIDER_UNAVAILABLE',id));(await this.log({rcloneRecovery:permanent?'reauthorization_required':'backoff',connectionId:id,retryAt:s.due}));}
 async tick(input:Input){
  if(this.closed||this.busy.has(input.id))return;this.busy.add(input.id);
  try{
   let s=this.states.get(input.id);if(s?.identity!==input.identity){if(s)(await this.release(input.id,s));s={identity:input.identity,due:0,failures:0};this.states.set(input.id,s);}if(!s)return;
   const current=async ()=>!this.closed&&(await input.currentIdentity())===input.identity;
   if(!(await current())){(await this.release(input.id,s));return;}
   if(s.token&&(!this.owns(input.id,s)||this.clock()>=(s.deadline??0))){(await this.failed(input.id,s));return;}
   if(this.clock()<s.due)return;
   if(!s.token&&!input.mounted()){s.healthy=false;s.due=this.clock()+2000;return;}
   if(s.token&&!input.mounted()){s.due=this.clock()+2000;return;}
   const result=await input.probe();if(!(await current())){(await this.release(input.id,s));return;}
   if(result==='healthy'){
    s.healthy=true;const recovered=!!s.token;if(recovered&&!this.owns(input.id,s)){(await this.failed(input.id,s));return;}
    if(recovered)(await transaction(this.db,async ()=>{(await this.db.prepare('UPDATE rclone_drive_mounts SET next_scan_at=?,error_code=NULL WHERE connection_id=?').run(this.clock(),input.id));(await this.db.prepare("UPDATE google_storage_exports SET next_attempt_at=?,error_code=NULL WHERE connection_id=? AND state='queued'").run(this.clock(),input.id));}));
    (await this.release(input.id,s));s.failures=0;s.due=this.clock()+30000;if(recovered)(await this.log({rcloneRecovery:'recovered',connectionId:input.id}));return;
   }
   s.healthy=false;
   if(result==='reauthorization'){(await this.failed(input.id,s,true));return;}
   if(s.token){s.due=this.clock()+2000;return;}
   if(!(await this.acquire(input.id,s))){s.due=this.clock()+2000;return;}
   if(!(await current())||!this.owns(input.id,s)){(await this.release(input.id,s));return;}
   s.deadline=this.clock()+90000;s.due=this.clock()+2000;(await this.log({rcloneRecovery:'restarting',connectionId:input.id}));
   try{await input.restart(async ()=>{if(!(await current())||!this.owns(input.id,s!))throw Error('RECOVERY_FENCE_LOST');});if(!(await current())){(await this.release(input.id,s));return;}}catch{if((await current()))(await this.failed(input.id,s));else (await this.release(input.id,s));}
  }finally{this.busy.delete(input.id);}
 }
 healthy(id:string){return this.states.get(id)?.healthy===true;}
 async forget(id:string){const s=this.states.get(id);if(s)(await this.release(id,s));this.states.delete(id);}
 async close(){this.closed=true;for(const [id,s] of this.states)(await this.release(id,s));this.states.clear();}
}
