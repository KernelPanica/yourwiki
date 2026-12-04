export type SiteProduct={id:string;name:string;url:string;logo:string;description:{ru:string;en:string}};
export type SiteProductsOptions={standalone?:boolean;fetch?:typeof fetch;clock?:()=>number;ttlMs?:number;timeoutMs?:number};
const sort=(list:SiteProduct[])=>list.sort((a,b)=>Number(b.id==='yourspace')-Number(a.id==='yourspace')||a.name.localeCompare(b.name,'en',{sensitivity:'base'}));
function address(value:unknown){
 if(typeof value!=='string'||!value.trim())return null;
 try{const u=new URL(value);return !u.username&&!u.password&&(u.protocol==='https:'||u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname))?u.href:null;}catch{return null;}
}
/** Public navigation metadata only. One in-flight refresh, five-minute cache, stale-on-error. */
export class SiteProducts{
 readonly origin:string;private options:SiteProductsOptions;private fallback:SiteProduct[];private cached:SiteProduct[]|undefined;private checkedAt=-Infinity;private pending:Promise<SiteProduct[]>|undefined;private controller:AbortController|undefined;private closed=false;
 constructor(spaceUrl:string,wikiUrl:string,options:SiteProductsOptions={}){
  this.options=options;
  const space=address(spaceUrl),wiki=address(wikiUrl);if(!space||!wiki)throw Error('Invalid ecosystem origin');this.origin=new URL(space).origin;
  this.fallback=[{id:'yourspace',name:'YourSpace',url:this.origin+'/',logo:this.origin+'/static/logo.svg',description:{ru:'Аккаунт и люди',en:'Account and people'}},{id:'yourwiki',name:'YourWiki',url:new URL(wiki).origin+'/',logo:this.origin+'/static/app-yourwiki.svg',description:{ru:'Документы',en:'Documents'}}];
 }
 private normalize(value:unknown){
  if(!value||typeof value!=='object'||!Array.isArray((value as any).products)||(value as any).products.length>32)throw Error('Invalid product list');
  const seen=new Set<string>(),items:SiteProduct[]=[];
  for(const p of (value as {products:unknown[]}).products){
   if(!p||typeof p!=='object')continue;const v=p as Record<string,any>,url=address(v.url),logo=address(v.logo);
   if(!url||!logo||new URL(logo).origin!==this.origin||typeof v.id!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(v.id)||seen.has(v.id)||typeof v.name!=='string'||!v.name.trim()||v.name.length>80||typeof v.description?.ru!=='string'||typeof v.description?.en!=='string'||v.description.ru.length>240||v.description.en.length>240)continue;
   seen.add(v.id);items.push({id:v.id,name:v.name,url,logo,description:{ru:v.description.ru,en:v.description.en}});
  }
  if(!seen.has('yourspace'))items.push(this.fallback[0]!);
  return sort(items);
 }
 async get():Promise<SiteProduct[]>{
  if(this.options.standalone)return [{id:'yourwiki',name:'YourWiki',url:this.fallback[1]!.url,logo:'/favicon.svg',description:{ru:'Документы',en:'Documents'}}];
  const now=(this.options.clock??Date.now)();
  if(this.closed||now-this.checkedAt<(this.options.ttlMs??300000))return structuredClone(this.cached??this.fallback);
  if(!this.pending){
   const controller=new AbortController();this.controller=controller;const timer=setTimeout(()=>controller.abort(),this.options.timeoutMs??1200);
   this.pending=(async()=>{
    try{const response=await (this.options.fetch??fetch)(this.origin+'/api/products',{signal:controller.signal,redirect:'error',headers:{accept:'application/json'}});if(!response.ok||!response.body)throw Error('Unavailable');
     const reader=response.body.getReader();let text='',size=0;const decoder=new TextDecoder();try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>65536)throw Error('Oversized');text+=decoder.decode(part.value,{stream:true});}text+=decoder.decode();}finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
     const items=this.normalize(JSON.parse(text));if(!this.closed)this.cached=items;
    }catch{/* An outage must never become a page error or discard the last good list. */}
    finally{clearTimeout(timer);this.checkedAt=(this.options.clock??Date.now)();this.pending=undefined;this.controller=undefined;}
    return this.cached??this.fallback;
   })();
  }
  // A stale successful list remains immediately available while it refreshes.
  return structuredClone(this.cached??await this.pending);
 }
 async close(){this.closed=true;this.controller?.abort();await this.pending;}
}
