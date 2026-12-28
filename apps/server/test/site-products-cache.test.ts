import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCache,type Cache} from '@yourworkspace/cache/integrated';
import {SiteProducts} from '../src/site-products.ts';
const source='https://space.test',publicUrl='https://wiki.test';
const product=(id:string)=>({id,name:id==='yourwiki'?'YourWiki':'YourTask',url:'https://'+id+'.test/',logo:source+'/static/'+id+'.svg',description:{ru:'Описание',en:'Description'}});
const response=()=>Response.json({products:[product('yourwiki'),product('yourtask')]});
function fake(overrides:Partial<Cache>={}):Cache{return{get:async()=>null,set:async()=>{},delete:async()=>{},close:async()=>{},...overrides};}
(test('shared SDK read-through cache hydrates another instance and isolates source and public origins',async t=>{
 const cache=await createCache({namespace:'wiki-public-sites-test'}),instances:SiteProducts[]=[];t.after(async()=>{for(const value of instances)await value.close();await cache.close();});let calls=0;
 const make=(space=source,wiki=publicUrl)=>{const value=new SiteProducts(space,wiki,{cache,clock:()=>0,fetch:async()=>{calls++;return response();}});instances.push(value);return value;};
 const first=await make().get();assert.equal(calls,1);const second=await make().get();assert.deepEqual(second,first);assert.equal(calls,1);first[0]!.name='mutated';assert.notEqual((await make().get())[0]!.name,'mutated');
 await make('https://other-space.test').get();await make(source,'https://other-wiki.test').get();assert.equal(calls,3);
}));
(test('invalid cached records are deleted and re-fetched; cache outages preserve last success',async t=>{
 let record='',deleted=0,calls=0,time=0,up=true;const memory=fake({get:async()=>record||null,set:async(_key,value,ttl)=>{record=value;assert.equal(ttl,86400);},delete:async()=>{deleted++;record='';}});
 const instances:SiteProducts[]=[];t.after(async()=>{for(const value of instances)await value.close();});
 const make=(cache=memory)=>{const value=new SiteProducts(source,publicUrl,{cache,clock:()=>time,ttlMs:100,fetch:async()=>{calls++;if(!up)throw Error('offline');return response();}});instances.push(value);return value;};
 const good=await make().get();const body=JSON.parse(record);body.products[0].logo='https://foreign.test/unsafe.svg';record=JSON.stringify(body);assert.deepEqual(await make().get(),good);assert.equal(deleted,1);assert.equal(calls,2);
 const unavailable=fake({get:async()=>{throw Error('cache offline');},set:async()=>{throw Error('cache offline');}});const directory=make(unavailable);assert.deepEqual(await directory.get(),good);up=false;time=101;assert.deepEqual(await directory.get(),good);await new Promise(setImmediate);assert.deepEqual(await directory.get(),good);
}));
(test('a cold stale backing record serves immediately while one upstream refresh runs',async t=>{
 let record='',time=0;const memory=fake({get:async()=>record||null,set:async(_key,value)=>{record=value;}});const initial=new SiteProducts(source,publicUrl,{cache:memory,clock:()=>time,ttlMs:100,fetch:async()=>response()});await initial.get();await initial.close();time=101;
 let release:(()=>void)|undefined,calls=0;const gate=new Promise<void>(resolve=>{release=resolve;});const directory=new SiteProducts(source,publicUrl,{cache:memory,clock:()=>time,ttlMs:100,fetch:async()=>{calls++;await gate;return response();}});t.after(async ()=>(await directory.close()));
 const [a,b]=await Promise.all([(directory.get()),(directory.get())]);assert.deepEqual(a,b);assert.equal(calls,1);release!();await new Promise(setImmediate);assert.deepEqual(await directory.get(),a);assert.equal(calls,1);
}));
(test('standalone does not contact a backing cache or another service',async()=>{
 let touched=0;const cache=fake({get:async()=>{touched++;return null;}});const directory=new SiteProducts(source,publicUrl,{standalone:true,cache,fetch:async()=>{touched++;throw Error('unused');}});assert.deepEqual((await directory.get()).map(p=>p.id),['yourwiki']);assert.equal(touched,0);await directory.close();
}));
(test('backing cache accepts the validated upstream limit plus the mandatory identity fallback',async()=>{
 const cache=await createCache({namespace:'wiki-bounded-list-test'});let calls=0;const instances:SiteProducts[]=[];
 try{const make=()=>{const value=new SiteProducts(source,publicUrl,{cache,clock:()=>0,fetch:async()=>{calls++;return Response.json({products:Array.from({length:32},(_,i)=>product('custom-'+i))});}});instances.push(value);return value;};assert.equal((await make().get()).length,33);assert.equal((await make().get()).length,33);assert.equal(calls,1);}finally{for(const value of instances)await value.close();await cache.close();}
}));
