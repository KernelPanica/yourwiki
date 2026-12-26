import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {waitForGoogle,discardGoogleResponse} from '../../apps/server/src/providers/google-wait.ts';
import {googleJson} from '../../apps/server/src/providers/google-json.ts';
import {GoogleReadHttp} from '../../apps/server/src/providers/google-read-http.ts';
import {GoogleCodeExchange} from '../../apps/server/src/providers/google-code-exchange.ts';
import {GoogleDiscoveryReader} from '../../apps/server/src/providers/google-discovery.ts';
import {DocumentError} from '../../apps/server/src/document-errors.ts';
const deferred=<T>()=>{let resolve!:(value:T)=>void,reject!:(error:unknown)=>void;const promise=new Promise<T>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const error=(code:string)=>(value:unknown)=>!!value&&typeof value==='object'&&'code' in value&&value.code===code;
const check=()=>{};
const tokenResponse=()=>Response.json({access_token:'synthetic-access',refresh_token:'synthetic-refresh',token_type:'Bearer',expires_in:3600});
const lease=()=>Object.freeze({check,credentials:()=>({clientId:'synthetic-client',clientSecret:'synthetic-secret',codeVerifier:'v'.repeat(43),redirectUri:'https://wiki.test/api/admin/google/oauth/callback',connectionId:'google',revision:1})});
const noListeners=(signal:AbortSignal)=>assert.equal(getEventListeners(signal,'abort').length,0);
async function settles<T>(promise:Promise<T>){let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Cancellation did not settle')),1000);})]);}finally{clearTimeout(timer);}}

test('shared waits clean listeners on success/error and discard fulfillment after cancellation',async()=>{
 const signal=new AbortController();assert.equal(await waitForGoogle(Promise.resolve(1),signal.signal),1);noListeners(signal.signal);
 const failure=Error('authority failed');await assert.rejects(waitForGoogle((Promise.reject(failure)),signal.signal),e=>e===failure);noListeners(signal.signal);
 const pending=deferred<Response>();let discarded=0;const work=waitForGoogle(pending.promise,signal.signal,{discard:discardGoogleResponse});assert.equal(getEventListeners(signal.signal,'abort').length,1);signal.abort();await assert.rejects(settles(work),error('PROVIDER_UNAVAILABLE'));noListeners(signal.signal);
 pending.resolve(new Response(new ReadableStream({cancel(){discarded++;}})));await delay(0);assert.equal(discarded,1);
 const already=new AbortController();already.abort();const late=deferred<number>(),pre=waitForGoogle(late.promise,already.signal);await assert.rejects(settles(pre),error('PROVIDER_UNAVAILABLE'));late.reject(Error('late failure'));await delay(0);noListeners(already.signal);
});

test('abort in the same turn as fulfillment wins and late cleanup cannot retain the wait',async()=>{
 const control=new AbortController(),value=deferred<number>();let discarded=0;
 const work=waitForGoogle(value.promise,control.signal,{discard:()=>{discarded++;throw Error('cleanup failed');}});value.resolve(7);control.abort();await assert.rejects(settles(work),error('PROVIDER_UNAVAILABLE'));await delay(0);assert.equal(discarded,1);noListeners(control.signal);
});

test('JSON cancellation interrupts an authority check and cancels/releases the body',async()=>{
 const control=new AbortController(),authority=deferred<void>(),entered=deferred<void>();let cancelled=0;
 const response=new Response(new ReadableStream({cancel(){cancelled++;}}));
 const work=googleJson(response,{signal:control.signal,maxBytes:100,check:()=>{entered.resolve();return authority.promise;}});await entered.promise;control.abort();await assert.rejects(settles(work),error('PROVIDER_UNAVAILABLE'));
 assert.equal(cancelled,1);assert.equal(response.body!.locked,false);noListeners(control.signal);authority.resolve();await delay(0);
});

test('JSON cancellation interrupts a pending body read and retains byte bounds',async()=>{
 const control=new AbortController(),reading=deferred<void>();let cancelled=0;
 const response=new Response(new ReadableStream({pull(){reading.resolve();},cancel(){cancelled++;}}));
 const work=googleJson(response,{signal:control.signal,maxBytes:100});await reading.promise;control.abort();await assert.rejects(settles(work),error('PROVIDER_UNAVAILABLE'));assert.equal(cancelled,1);assert.equal(response.body!.locked,false);noListeners(control.signal);
 await assert.rejects(googleJson(Response.json({large:'x'.repeat(101)}),{signal:new AbortController().signal,maxBytes:100}),error('PROVIDER_UNAVAILABLE'));
});

test('read cancellation aborts active HTTP, discards late response, removes parent listeners and permits a fresh read',async t=>{
 const pending=deferred<Response>(),started=deferred<void>(),control=new AbortController();let requests=0,signal:AbortSignal|undefined,discarded=0;
 const http=new GoogleReadHttp({access:async()=> 'synthetic-access',invalidate:check},{fetch:async(_url,init)=>{requests++;signal=init!.signal as AbortSignal;assert.equal(init!.redirect,'manual');if(requests===1){started.resolve();return pending.promise;}return Response.json({id:'fresh'});}});t.after(async ()=>(await http.close()));
 const work=http.file('file','id',{signal:control.signal,check});await started.promise;control.abort();await assert.rejects(settles(work),error('PROVIDER_CANCELLED'));assert.equal(signal!.aborted,true);noListeners(control.signal);
 assert.deepEqual(await http.file('file','id',{check}),{id:'fresh'});pending.resolve(new Response(new ReadableStream({cancel(){discarded++;}})));await delay(0);assert.equal(discarded,1);assert.equal(requests,2);
});

test('read body cancellation and timeout are bounded, preserve authority errors and do not exhaust read slots',async t=>{
 const bodyStarted=deferred<void>(),control=new AbortController();let requestSignal:AbortSignal|undefined,cancelled=0,requests=0;
 const http=new GoogleReadHttp({access:async()=> 'synthetic-access',invalidate:check},{timeoutMs:30,fetch:async(_url,init)=>{requestSignal=init!.signal as AbortSignal;requests++;if(requests===1)return new Response(new ReadableStream({pull(){bodyStarted.resolve();},cancel(){cancelled++;}}));return Response.json({ok:true});}});t.after(async ()=>(await http.close()));
 const work=http.file('file','id',{signal:control.signal,check});await bodyStarted.promise;control.abort();await assert.rejects(settles(work),error('PROVIDER_CANCELLED'));assert.equal(requestSignal!.aborted,true);assert.equal(cancelled,1);noListeners(control.signal);
 await assert.rejects(settles((http.file('file','id',{check:()=>new Promise(()=>{})}))),error('PROVIDER_UNAVAILABLE'));
 await assert.rejects(http.file('file','id',{check:()=>{throw new DocumentError('ACCESS_DENIED');}}),e=>e instanceof DocumentError&&e.code==='ACCESS_DENIED');
 assert.deepEqual(await http.file('file','id',{check}),{ok:true});
});

test('close interrupts a fetch that ignores abort without waiting for the late response',async()=>{
 const started=deferred<void>(),late=deferred<Response>();let signal:AbortSignal|undefined,cancelled=0;
 const http=new GoogleReadHttp({access:async()=> 'synthetic-access',invalidate:check},{fetch:async(_url,init)=>{signal=init!.signal as AbortSignal;started.resolve();return late.promise;}});
 const work=http.file('file','id',{check});await started.promise;await settles((http.close()));await assert.rejects(work,error('PROVIDER_CANCELLED'));assert.equal(signal!.aborted,true);
 late.resolve(new Response(new ReadableStream({cancel(){cancelled++;}})));await delay(0);assert.equal(cancelled,1);await assert.rejects(http.file('file','id',{check}),error('PROVIDER_CANCELLED'));
});

test('code exchange cancellation aborts HTTP and discards late tokens, and a submitted consent lease is never reused',async t=>{
 const pending=deferred<Response>(),started=deferred<void>(),control=new AbortController(),consent=lease();let requests=0,requestSignal:AbortSignal|undefined,cancelled=0;
 const exchange=new GoogleCodeExchange({fetch:async(_url,init)=>{requests++;requestSignal=init!.signal as AbortSignal;assert.equal(init!.method,'POST');if(requests===1){started.resolve();return pending.promise;}return tokenResponse();}});t.after(async ()=>(await exchange.close()));
 const work=exchange.exchange(consent,'synthetic-code',{signal:control.signal,check});await started.promise;control.abort();await assert.rejects(settles(work),error('PROVIDER_CANCELLED'));assert.equal(requestSignal!.aborted,true);noListeners(control.signal);
 await assert.rejects(exchange.exchange(consent,'synthetic-code',{check}),error('PROVIDER_CONFIG_CHANGED'));assert.equal(requests,1);
 pending.resolve(new Response(new ReadableStream({cancel(){cancelled++;}})));await delay(0);assert.equal(cancelled,1);
 const fresh=await exchange.exchange(lease(),'new-consent-code',{check});assert.deepEqual((await fresh.credentials()),{accessToken:'synthetic-access',refreshToken:'synthetic-refresh'});assert.equal(requests,2);
});

test('code exchange aborts stalled token body and authority waits without retrying the submitted code',async t=>{
 const bodyStarted=deferred<void>(),control=new AbortController(),consent=lease();let cancelled=0,requests=0;
 const exchange=new GoogleCodeExchange({timeoutMs:30,fetch:async()=>{requests++;return new Response(new ReadableStream({pull(){bodyStarted.resolve();},cancel(){cancelled++;}}));}});t.after(async ()=>(await exchange.close()));
 const work=exchange.exchange(consent,'synthetic-code',{signal:control.signal,check});await bodyStarted.promise;control.abort();await assert.rejects(settles(work),error('PROVIDER_CANCELLED'));assert.equal(cancelled,1);assert.equal(requests,1);
 await assert.rejects(exchange.exchange(consent,'synthetic-code',{check}),error('PROVIDER_CONFIG_CHANGED'));assert.equal(requests,1);
 const blocked=lease();await assert.rejects(settles((exchange.exchange(blocked,'another-code',{check:()=>new Promise(()=>{})}))),error('PROVIDER_UNAVAILABLE'));assert.equal(requests,1);
 await assert.rejects(exchange.exchange(blocked,'another-code',{check}),error('PROVIDER_CONFIG_CHANGED'));
});

test('discovery list cancellation aborts the active HTTP body, discards the page and allows a new inventory read',async t=>{
 const reading=deferred<void>(),control=new AbortController();let cancel=0,lists=0,signal:AbortSignal|undefined;
 const discovery=new GoogleDiscoveryReader('folder',{access:async()=> 'synthetic-access',invalidate:check},async()=>[],{fetch:async(url,init)=>{
  const target=new URL(String(url));if(target.pathname==='/drive/v3/files'){lists++;signal=init!.signal as AbortSignal;if(lists===1)return new Response(new ReadableStream({pull(){reading.resolve();},cancel(){cancel++;}}));return Response.json({files:[]});}
  return Response.json({id:'folder',mimeType:'application/vnd.google-apps.folder',version:'1',parents:[],ownedByMe:true,shared:false,trashed:false});
 }});t.after(async ()=>(await discovery.close()));
 const work=discovery.page({},{signal:control.signal,check});await reading.promise;control.abort();await assert.rejects(settles(work),error('PROVIDER_CANCELLED'));assert.equal(signal!.aborted,true);assert.equal(cancel,1);
 assert.deepEqual(await discovery.page({},{check}),{folderId:'folder',items:[],nextPageToken:null});assert.equal(lists,2);noListeners(control.signal);
});

test('discovery deadline interrupts a stalled authority wait without closing the reader for later pages',async t=>{
 const discovery=new GoogleDiscoveryReader('folder',{access:async()=> 'synthetic-access',invalidate:check},async()=>[],{totalMs:30,fetch:async url=>new URL(String(url)).pathname==='/drive/v3/files'?Response.json({files:[]}):Response.json({id:'folder',mimeType:'application/vnd.google-apps.folder',version:'1',parents:[],ownedByMe:true,shared:false,trashed:false})});t.after(async ()=>(await discovery.close()));
 await assert.rejects(settles((discovery.page({},{check:()=>new Promise(()=>{})}))),error('PROVIDER_UNAVAILABLE'));
 assert.deepEqual(await discovery.page({},{check}),{folderId:'folder',items:[],nextPageToken:null});
});
