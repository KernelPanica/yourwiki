import {createHash} from 'node:crypto';
import {createPublicCache} from './cache/public-cache.ts';
import type {Cache} from './cache/installed-cache.ts';
export type SiteProduct={id:string;name:string;url:string;logo:string;description:{ru:string;en:string}};
export type SiteProductsOptions={standalone?:boolean;fetch?:typeof fetch;clock?:()=>number;ttlMs?:number;timeoutMs?:number;cache?:Cache};
const sort=(list:SiteProduct[])=>list.sort((a,b)=>Number(b.id==='yourspace')-Number(a.id==='yourspace')||a.name.localeCompare(b.name,'en',{sensitivity:'base'}));
function address(value:unknown){
 if(typeof value!=='string'||!value.trim())return null;
 try{const u=new URL(value);return !u.username&&!u.password&&(u.protocol==='https:'||u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname))?u.href:null;}catch{return null;}
}
/** Public navigation metadata only. Read-through backing cache, single refresh and stale-on-error. */
const STALE_TTL_SECONDS=86400;
export class SiteProducts{
 readonly origin:string;private options:SiteProductsOptions;private fallback:SiteProduct[];private cached:SiteProduct[]|undefined;private checkedAt=-Infinity;private fetchedAt=-Infinity;private pending:Promise<SiteProduct[]>|undefined;private hydrating:Promise<void>|undefined;private hydrated=false;private controller:AbortController|undefined;private closed=false;private cache:Cache|undefined;private ownsCache:boolean;private scope:string;private key:string;
 constructor(spaceUrl:string|undefined,wikiUrl:string,options:SiteProductsOptions={}){
  options={...options,standalone:options.standalone||!spaceUrl};this.options=options;
  const wiki=address(wikiUrl),space=address(spaceUrl);if(!wiki||spaceUrl&&!space)throw Error('Invalid ecosystem origin');this.origin=new URL(space??wiki).origin;
  this.fallback=[{id:'yourspace',name:'YourSpace',url:this.origin+'/',logo:this.origin+'/static/logo.svg',description:{ru:'Аккаунт и люди',en:'Account and people'}},{id:'yourwiki',name:'YourWiki',url:new URL(wiki).origin+'/',logo:this.origin+'/static/app-yourwiki.svg',description:{ru:'Документы',en:'Documents'}}];
  this.scope=JSON.stringify({version:1,source:this.origin,publicUrl:new URL(wiki).origin});this.key='directory:'+createHash('sha256').update(this.scope).digest('hex');
  this.cache=options.standalone?undefined:options.cache??createPublicCache('yourwiki-public-products-v1');this.ownsCache=!options.cache;
 }
 private normalize(value:unknown,maxItems=32){
  if(!value||typeof value!=='object'||!Array.isArray((value as any).products)||(value as any).products.length>maxItems)throw Error('Invalid product list');
  const seen=new Set<string>(),items:SiteProduct[]=[];
  for(const p of (value as {products:unknown[]}).products){
   if(!p||typeof p!=='object')continue;const v=p as Record<string,any>,url=address(v.url),logo=address(v.logo);
   if(!url||!logo||new URL(logo).origin!==this.origin||typeof v.id!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(v.id)||seen.has(v.id)||typeof v.name!=='string'||!v.name.trim()||v.name.length>80||typeof v.description?.ru!=='string'||typeof v.description?.en!=='string'||v.description.ru.length>240||v.description.en.length>240)continue;
   seen.add(v.id);items.push({id:v.id,name:v.name,url,logo,description:{ru:v.description.ru,en:v.description.en}});
  }
  if(!seen.has('yourspace'))items.push(this.fallback[0]!);
  return sort(items);
 }
 private now(){return(this.options.clock??Date.now)();}
 private fresh(){return this.now()-this.checkedAt<(this.options.ttlMs??300000);}
 private async readCache(){
  if(!this.cache)return;
  try{
   const value=await this.cache.get(this.key);if(!value)return;
   try{
    if(Buffer.byteLength(value)>65536)throw Error();const record=JSON.parse(value) as {version?:unknown;scope?:unknown;at?:unknown;products?:unknown};
    if(record.version!==1||record.scope!==this.scope||typeof record.at!=='number'||!Number.isFinite(record.at)||record.at<0||record.at>this.now()+60000||this.now()-record.at>STALE_TTL_SECONDS*1000||!Array.isArray(record.products))throw Error();
    const items=this.normalize({products:record.products},33);if(JSON.stringify(items)!==JSON.stringify(record.products))throw Error();
    if(!this.closed&&record.at>=this.fetchedAt){this.cached=items;this.fetchedAt=record.at;this.checkedAt=record.at;}
   }catch{await this.cache.delete(this.key).catch(()=>{});}
  }catch{/* Cache failures must not hide the upstream or last good list. */}
 }
 private async refresh(skipCacheRead:boolean){
  let timer:Awaited<ReturnType<typeof setTimeout>>|undefined;
  try{
   if(!skipCacheRead){await this.readCache();if(this.closed)return this.cached??this.fallback;if(this.cached&&this.fresh())return this.cached;}
   const controller=new AbortController();this.controller=controller;
   const upstream=((async()=>{
    const response=await(this.options.fetch??fetch)(this.origin+'/api/products',{signal:controller.signal,redirect:'error',headers:{accept:'application/json'}});if(!response.ok||!response.body)throw Error('Unavailable');
    const reader=response.body.getReader();let text='',size=0;const decoder=new TextDecoder();try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>65536)throw Error('Oversized');text+=decoder.decode(part.value,{stream:true});}text+=decoder.decode();}finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
    return this.normalize(JSON.parse(text));
   })());
   const timeout=new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('Product directory timeout'));},this.options.timeoutMs??1200);});
   const items=await Promise.race([upstream,timeout]);
   if(!this.closed){this.cached=items;this.fetchedAt=this.checkedAt=this.now();await this.cache?.set(this.key,JSON.stringify({version:1,scope:this.scope,at:this.fetchedAt,products:items}),STALE_TTL_SECONDS).catch(()=>{});}
  }catch{this.checkedAt=this.now();/* An outage must not discard the last good list. */}
  finally{clearTimeout(timer);this.controller=undefined;}
  return this.cached??this.fallback;
 }
 async get():Promise<SiteProduct[]>{
  if(this.options.standalone)return[{id:'yourwiki',name:'YourWiki',url:this.fallback[1]!.url,logo:'/favicon.svg',description:{ru:'Документы',en:'Documents'}}];
  if(this.closed||this.fresh())return structuredClone(this.cached??this.fallback);
  let justHydrated=false;
  if(!this.cached&&!this.hydrated){this.hydrating??=this.readCache().finally(()=>{this.hydrated=true;this.hydrating=undefined;});await this.hydrating;justHydrated=true;if(this.closed||this.cached&&this.fresh())return structuredClone(this.cached??this.fallback);}
  this.pending??=this.refresh(justHydrated).finally(()=>{this.pending=undefined;});
  return structuredClone(this.cached??await this.pending);
 }
 async close(){if(this.closed)return;this.closed=true;this.controller?.abort();await this.hydrating;await this.pending;if(this.ownsCache)await this.cache?.close().catch(()=>{});}
}
