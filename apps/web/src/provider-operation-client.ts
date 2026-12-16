import {api,ApiError} from './api.ts';
import {parseSourceDelivery,type SourceDelivery} from './provider-delivery-client.ts';
import {parseProviderSync,type IncomingSync} from './provider-sync-client.ts';
import {parseSyncAction,type SyncAction} from './provider-sync-action-client.ts';
import {subscribeChanges} from './live-updates.ts';
import {blockSession,onSessionBlocked,sessionIsCurrent,sessionSnapshot} from './session-fence.ts';

export type OperationTimelineSeed={seed:string;cursor:string;serverTime:number;expiresAt:number};
export type OperationTimelineAnchor={value:OperationTimelineSeed;receivedAt:number};
export type OperationEvent={cursor:string;documentId:string;serverTime:number}&(
 {kind:'delivery';status:SourceDelivery}|{kind:'sync';status:IncomingSync}|{kind:'action';status:SyncAction|null});
export type OperationTimelineSnapshot={entries:OperationEvent[];phase:'connecting'|'live'|'reconnecting'|'expired'|'blocked';busy:boolean;errorCode:string|null};
const decimal=(value:unknown):value is string=>typeof value==='string'&&/^(?:0|[1-9][0-9]{0,30})$/.test(value);
const opaque=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=16384&&!/[\x00-\x20\x7f]/.test(value);
const time=(value:unknown):value is number=>Number.isSafeInteger(value)&&Number(value)>=0&&Number(value)<=8640000000000000;
const invalid=():never=>{throw new ApiError('INVALID_OPERATION_TIMELINE');};
function record(value:unknown){if(!value||typeof value!=='object'||Array.isArray(value))invalid();return value as Record<string,unknown>;}
function limits(value:unknown){const row=record(value);if(row.maxPageSize!==100||row.retention!=='no-automatic-expiry')invalid();}
export function parseOperationSeed(value:unknown):OperationTimelineSeed{
 const row=record(value);if(!opaque(row.seed)||!decimal(row.cursor)||!time(row.serverTime)||!time(row.expiresAt)||row.expiresAt<=row.serverTime)invalid();
 return {seed:row.seed as string,cursor:row.cursor as string,serverTime:row.serverTime as number,expiresAt:row.expiresAt as number};
}
export function parseOperationEvent(value:unknown,documentId:string):OperationEvent{
 const row=record(value);if(Object.keys(row).length!==5||Object.keys(row).some(key=>!['cursor','documentId','serverTime','kind','status'].includes(key))||!decimal(row.cursor)||row.documentId!==documentId||!time(row.serverTime))invalid();
 const base={cursor:row.cursor as string,documentId,serverTime:row.serverTime as number};
 if(row.kind==='delivery')return {...base,kind:'delivery',status:parseSourceDelivery(row.status,documentId)};
 if(row.kind==='sync')return {...base,kind:'sync',status:parseProviderSync(row.status,documentId)};
 if(row.kind==='action')return {...base,kind:'action',status:row.status===null?null:parseSyncAction(row.status,documentId)};
 return invalid();
}
export function operationOpenBoundary(anchor:OperationTimelineAnchor,now=performance.now()){
 const value=parseOperationSeed(anchor.value);if(!Number.isFinite(now)||!Number.isFinite(anchor.receivedAt)||now<anchor.receivedAt)invalid();
 return {seed:value.seed,since:Math.floor(value.serverTime+now-anchor.receivedAt)};
}
type Options={documentId:string;csrf:string;anchor:OperationTimelineAnchor;openedAt?:number;pollMs?:number;request?:(url:string,init?:RequestInit)=>Promise<unknown>;onSessionLost?:()=>void;online?:()=>boolean;events?:Pick<EventTarget,'addEventListener'|'removeEventListener'>};
/** One read-only journal subscription per open file-information panel. Only admission can be retried. */
export class ProviderOperationClient{
 readonly documentId:string;
 private options:Options;private request:NonNullable<Options['request']>;private boundary:{seed:string;since:number};private generation=sessionSnapshot().generation;
 private lifetime=new AbortController();private listeners=new Set<()=>void>();private entries=new Map<string,OperationEvent>();private cursor:string|null=null;private started=false;private disposed=false;private running=false;private again=false;private failures=0;private timer:ReturnType<typeof setTimeout>|undefined;
 private removeFence=()=>{};private removeChanges=()=>{};private removeEvents=()=>{};
 private state:OperationTimelineSnapshot={entries:[],phase:'connecting',busy:false,errorCode:null};
 constructor(options:Options){if(!options.documentId||!options.csrf||!Number.isSafeInteger(options.pollMs??1500)||(options.pollMs??1500)<10)throw new Error('INVALID_OPERATION_TIMELINE_OPTIONS');this.options={...options,anchor:{...options.anchor,value:parseOperationSeed(options.anchor.value)}};this.documentId=options.documentId;this.request=options.request??api;this.boundary=operationOpenBoundary(this.options.anchor,options.openedAt);}
 private current(){return !this.disposed&&!this.lifetime.signal.aborted&&sessionIsCurrent(this.generation);}
 snapshot():OperationTimelineSnapshot{return {...this.state,entries:this.current()?structuredClone(this.state.entries):[]};}
 subscribe(listener:()=>void){this.listeners.add(listener);return()=>{this.listeners.delete(listener);};}
 private update(value:Partial<OperationTimelineSnapshot>){if(this.disposed)return;this.state={...this.state,...value};for(const listener of [...this.listeners])try{listener();}catch{/* Optional history must not interrupt the editor. */}}
 private watching(){clearTimeout(this.timer);this.timer=undefined;this.removeChanges();this.removeEvents();}
 deny(code='ACCESS_DENIED'){if(this.disposed)return;this.watching();this.lifetime.abort();this.entries.clear();this.update({entries:[],phase:'blocked',busy:false,errorCode:code});}
 start(){if(this.started||this.disposed)return;this.started=true;this.removeFence=onSessionBlocked(()=>this.deny('SESSION_REQUIRED'));if(!this.current())return;
  this.removeChanges=subscribeChanges(event=>{if(event.type==='all'||event.documentIds.includes(this.documentId))this.refresh();});
  const target=this.options.events??(typeof window==='undefined'?undefined:window),wake=()=>this.refresh();
  if(target){target.addEventListener('online',wake);target.addEventListener('focus',wake);this.removeEvents=()=>{target.removeEventListener('online',wake);target.removeEventListener('focus',wake);};}
  this.refresh();
 }
 refresh(){if(!this.current()||this.state.phase==='expired'||this.state.phase==='blocked')return;clearTimeout(this.timer);if(this.running){this.again=true;return;}void this.read();}
 private schedule(immediate=false){if(!this.current()||this.state.phase==='expired'||this.state.phase==='blocked')return;clearTimeout(this.timer);this.timer=setTimeout(()=>{this.timer=undefined;this.refresh();},immediate?0:Math.min(15000,(this.options.pollMs??1500)*2**Math.min(this.failures,4)));}
 private async read(){if(this.running||!this.current())return;
  if(!(this.options.online??(()=>typeof navigator==='undefined'||navigator.onLine!==false))()){this.update({phase:'reconnecting',busy:false,errorCode:'NETWORK_ERROR'});this.schedule();return;}
  this.running=true;this.again=false;this.update({busy:true});let remaining=false;
  try{
   if(!this.cursor){const raw=await this.request('/api/documents/'+encodeURIComponent(this.documentId)+'/operations/open',{method:'POST',signal:this.lifetime.signal,headers:{'content-type':'application/json','x-csrf-token':this.options.csrf},body:JSON.stringify(this.boundary)});if(!this.current())return;const opened=record(raw);limits(opened.limits);if(!opaque(opened.cursor)||!time(opened.serverTime))invalid();this.cursor=opened.cursor as string;}
   for(let page=0;page<10;page++){
    const cursor=this.cursor!,raw=await this.request('/api/documents/'+encodeURIComponent(this.documentId)+'/operations/events?'+new URLSearchParams({cursor,limit:'100'}),{signal:this.lifetime.signal});if(!this.current())return;
    const result=record(raw);limits(result.limits);if(!Array.isArray(result.items)||result.items.length>100||!opaque(result.nextCursor)||typeof result.hasMore!=='boolean'||!time(result.serverTime)||result.hasMore&&result.nextCursor===cursor)invalid();
    const incoming=(result.items as unknown[]).map(value=>parseOperationEvent(value,this.documentId));
    for(const entry of incoming){if(entry.serverTime<this.boundary.since||BigInt(entry.cursor)<=BigInt(this.options.anchor.value.cursor))invalid();const old=this.entries.get(entry.cursor);if(old&&JSON.stringify(old)!==JSON.stringify(entry))invalid();}
    for(const entry of incoming)this.entries.set(entry.cursor,entry);
    this.cursor=result.nextCursor as string;this.failures=0;remaining=result.hasMore as boolean;
    const entries=[...this.entries.values()].sort((a,b)=>a.serverTime-b.serverTime||(BigInt(a.cursor)<BigInt(b.cursor)?-1:BigInt(a.cursor)>BigInt(b.cursor)?1:0));
    this.update({entries,phase:'live',errorCode:null});if(!remaining)break;
   }
  }catch(error){remaining=false;if(!this.current())return;const code=error instanceof ApiError?error.code:'NETWORK_ERROR';if(code==='SESSION_REQUIRED'){blockSession();this.options.onSessionLost?.();}else if(['ACCESS_DENIED','NOT_FOUND','CSRF_REJECTED'].includes(code))this.deny(code);else if(code==='TIMELINE_EXPIRED'){this.deny(code);}else{this.failures++;this.update({phase:'reconnecting',errorCode:code});}}
  finally{this.running=false;if(this.current()){this.update({busy:false});this.schedule(remaining||this.again);}}
 }
 dispose(){if(this.disposed)return;this.watching();this.lifetime.abort();this.removeFence();this.entries.clear();this.state={entries:[],phase:'blocked',busy:false,errorCode:null};this.disposed=true;this.listeners.clear();}
}
