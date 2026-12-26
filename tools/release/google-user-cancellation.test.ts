import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {openDatabase} from '../../apps/server/src/database.ts';
import {buildApp} from '../../apps/server/src/app.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';
import {ProviderConnections} from '../../apps/server/src/providers/connections.ts';
import {GoogleConnect} from '../../apps/server/src/providers/google-connect.ts';
import {GoogleDiscoveryRequests} from '../../apps/server/src/providers/google-discovery-jobs.ts';
import {GoogleDiscoveryWorker} from '../../apps/server/src/providers/google-discovery-worker.ts';
import {GoogleDiscoveryClient} from '../../apps/web/src/google-discovery.ts';
import {resumeSession} from '../../apps/web/src/session-fence.ts';

const origin='https://wiki.test';
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {promise,resolve};}
const token=()=>Response.json({access_token:'synthetic-access',refresh_token:'new-refresh',token_type:'Bearer',expires_in:3600});
function metadata(url:URL){return Response.json(url.pathname.endsWith('/about')?{user:{me:true,permissionId:'account'}}:{id:'folder',mimeType:'application/vnd.google-apps.folder',version:'1',ownedByMe:true,shared:true,trashed:false});}
async function fixture(t:any,request:typeof fetch){
 const db=(await openDatabase(':memory:')),codec=new FernetCodec(randomBytes(32).toString('base64url')),configs=new SecretConfigs(codec);
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga'),('other','other','Other','!','giga')"));
 const connections=new ProviderConnections(db,configs);(await connections.create('admin',{id:'google',provider:'google',label:'Drive',path:'/',folderId:null,config:{root:'folder',client_id:'client',client_secret:'synthetic-secret',refresh_token:'old-refresh',google_account_id:'account'}}));
 const session=(await createSession(db,'admin')),other=(await createSession(db,'other')),connect=new GoogleConnect(db,configs,origin,{fetch:request}),discovery=new GoogleDiscoveryRequests(db,configs);
 const app=(await buildApp({database:db,publicUrl:origin,googleConnect:connect,googleDiscovery:discovery,siteProducts:{fetch:async()=>new Response('{}',{status:503})}}));
 t.after(async()=>{await app.close();codec.close();(await db.close());});
 const headers={origin,cookie:'yourwiki_v2_session='+session.token,'x-csrf-token':session.csrf};
 const post=(url:string,payload:unknown,custom=headers)=>app.inject({method:'POST',url,headers:custom,payload});
 const start=()=>post('/api/admin/google/connect/start',{connectionId:'google',baseRevision:1});
 return {db,configs,connect,discovery,app,headers,post,start,other};
}

for(const stage of ['exchange','verification'] as const)test(`HTTP consent cancellation fences a delayed ${stage}, preserves other checks and requires fresh consent`,async t=>{
 const entered=deferred<void>(),late=deferred<Response>();let waiting=true,signal:AbortSignal|undefined,discarded=0,exchanges=0;
 const f=(await fixture(t,async(url,init)=>{
  const target=new URL(String(url));
  if(target.hostname==='oauth2.googleapis.com'){exchanges++;if(stage==='exchange'&&waiting){signal=init?.signal??undefined;entered.resolve();return late.promise;}return token();}
  if(stage==='verification'&&waiting&&target.pathname.endsWith('/about')){signal=init?.signal??undefined;entered.resolve();return late.promise;}
  return metadata(target);
 }));
 const first=(await f.start()).json(),state=new URL(first.authorizationUrl).searchParams.get('state')!;
 const complete=f.post('/api/admin/google/connect/complete',{state,code:'synthetic-code'});await entered.promise;
 const wrong=await f.post('/api/admin/google/connect/cancel',{state},{...f.headers,cookie:'yourwiki_v2_session='+f.other.token,'x-csrf-token':f.other.csrf});assert.equal(wrong.statusCode,400);assert.equal(signal?.aborted,false);
 const cancel=await f.post('/api/admin/google/connect/cancel',{state});assert.equal(cancel.statusCode,200);assert.equal(cancel.json().cancelled,true);
 assert.equal((await complete).statusCode,409);assert.equal(signal?.aborted,true);
 const body=new ReadableStream<Uint8Array>({cancel(){discarded++;}});late.resolve(new Response(body,{status:200}));await delay(5);assert.equal(discarded,1);
 assert.equal(((await f.db.prepare("SELECT revision FROM provider_connections WHERE id='google'").get()) as any).revision,1);
 assert.equal(f.configs.decrypt(((await f.db.prepare("SELECT encrypted_config FROM provider_connections WHERE id='google'").get()) as any).encrypted_config).refresh_token,'old-refresh');
 assert.equal(((await f.db.prepare('SELECT count(*) n FROM provider_google_connect_results').get()) as any).n,0);
 waiting=false;
 const checked=await f.post('/api/admin/google/connect/check',{connectionId:'google',baseRevision:1});assert.equal(checked.statusCode,200,checked.body);
 const second=(await f.start()).json(),next=new URL(second.authorizationUrl);assert.notEqual(next.searchParams.get('state'),state);assert.notEqual(next.searchParams.get('code_challenge'),new URL(first.authorizationUrl).searchParams.get('code_challenge'));
 assert.equal((await f.post('/api/admin/google/connect/complete',{state,code:'synthetic-code'})).statusCode,400);
 const success=await f.post('/api/admin/google/connect/complete',{state:next.searchParams.get('state'),code:'new-code'});assert.equal(success.statusCode,200,success.body);assert.equal(success.json().revision,2);
 const after=await f.post('/api/admin/google/connect/cancel',{state:next.searchParams.get('state')});assert.equal(after.json().cancelled,false);assert.equal(after.json().result.revision,2);assert.ok(exchanges>=2);
});

test('explicit HTTP discovery cancellation stops only its worker lease and a fresh list can succeed',async t=>{
 const entered=deferred<void>(),late=deferred<Response>();let wait=true,signal:AbortSignal|undefined;
 const f=(await fixture(t,async(url,init)=>{
  const target=new URL(String(url));if(target.hostname==='oauth2.googleapis.com')return token();
  if(target.pathname==='/drive/v3/files'){if(wait){signal=init?.signal??undefined;entered.resolve();return late.promise;}return Response.json({files:[],incompleteSearch:false});}
  return metadata(target);
 }));
 const worker=new GoogleDiscoveryWorker(f.db,f.configs,{fetch:async(url,init)=>{
  const target=new URL(String(url));if(target.hostname==='oauth2.googleapis.com')return token();
  if(target.pathname==='/drive/v3/files'){if(wait){signal=init?.signal??undefined;entered.resolve();return late.promise;}return Response.json({files:[]});}return metadata(target);
 }});t.after(async ()=>(await worker.close()));
 const input=()=>({requestId:randomUUID(),connectionId:'google',baseRevision:1,folderId:null,previousOperationId:null});
 const first=await f.post('/api/admin/google/discovery',input());assert.equal(first.statusCode,202,first.body);const id=first.json().operationId;
 const pending=worker.runOnce();await entered.promise;
 const other=await f.post('/api/admin/google/discovery',input());const otherId=other.json().operationId;
 const status=await f.app.inject({url:'/api/admin/google/discovery/'+id,headers:f.headers});assert.equal(status.json().state,'running');assert.equal(signal?.aborted,false);
 const cancelled=await f.post('/api/admin/google/discovery/'+id+'/cancel',{});assert.equal(cancelled.statusCode,200,cancelled.body);assert.equal(cancelled.json().errorCode,'PROVIDER_CANCELLED');
 assert.equal(await pending,'interrupted');assert.equal(signal?.aborted,true);assert.equal((await f.discovery.status('admin',otherId)).state,'queued');
 late.resolve(Response.json({files:[]}));await delay(5);assert.equal(((await f.db.prepare('SELECT encrypted_page FROM provider_google_discovery_jobs WHERE job_id=?').get(id)) as any).encrypted_page,null);
 wait=false;assert.equal(await worker.runOnce(),'discovered');assert.equal((await f.discovery.status('admin',otherId)).state,'succeeded');assert.equal((await f.discovery.status('admin',id)).errorCode,'PROVIDER_CANCELLED');
});

test('discovery client cancellation recovers the submitted request identity, ignores late response, and starts a fresh read',async()=>{
 resumeSession();const first=deferred<unknown>(),requests:{url:string;body:any;signal:AbortSignal|null|undefined}[]=[],id=randomUUID();let admission=0;
 const client=new GoogleDiscoveryClient({connectionId:'google',revision:1,csrf:'test-csrf',request:async(url,init)=>{
  const body=init?.body?JSON.parse(String(init.body)):null;requests.push({url,body,signal:init?.signal});
  if(url==='/api/admin/google/discovery'){admission++;if(admission===1)return first.promise;return {operationId:id,state:'queued',page:null,hasMore:false,errorCode:null};}
  if(url.endsWith('/cancel'))return {operationId:id,state:'failed',page:null,hasMore:false,errorCode:'PROVIDER_CANCELLED'};
  return {operationId:id,state:'running',page:null,hasMore:false,errorCode:null};
 }});
 try{
  const pending=client.start();await delay(0);await client.cancel();assert.equal(requests[0]!.signal?.aborted,true);assert.equal(client.snapshot().phase,'cancelled');assert.deepEqual(requests[0]!.body,requests[1]!.body);
  first.resolve({operationId:id,state:'running',page:null,hasMore:false,errorCode:null});await pending;assert.equal(client.snapshot().phase,'cancelled');
  await client.start();assert.notEqual(requests[3]!.body.requestId,requests[0]!.body.requestId);
 }finally{client.dispose();}
});

test('installations without Google connect do not expose cancellation routes or advertise support',async t=>{
 const db=(await openDatabase(':memory:'));(await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga')"));
 const session=(await createSession(db,'admin')),app=(await buildApp({database:db,publicUrl:origin,siteProducts:{fetch:async()=>new Response('{}',{status:503})}}));t.after(async()=>{await app.close();(await db.close());});
 const headers={origin,cookie:'yourwiki_v2_session='+session.token,'x-csrf-token':session.csrf};
 const account=await app.inject({url:'/api/account',headers});assert.equal(account.statusCode,200);assert.equal(Boolean(account.json().features?.googleConnect),false);
 assert.equal((await app.inject({method:'POST',url:'/api/admin/google/connect/cancel',headers,payload:{state:'x'.repeat(43)}})).statusCode,404);
 assert.equal((await app.inject({method:'POST',url:'/api/admin/google/discovery/'+randomUUID()+'/cancel',headers,payload:{}})).statusCode,404);
});
