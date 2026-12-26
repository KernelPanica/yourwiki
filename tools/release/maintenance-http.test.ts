import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';
import {ProviderConnections} from '../../apps/server/src/providers/connections.ts';
import {setTimeout as delay} from 'node:timers/promises';
import {buildApp} from '../../apps/server/src/app.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {maintenanceState,setManualMaintenance,withBackupPause} from '../../apps/server/src/maintenance-state.ts';
import {createRequire} from 'node:module';
const {maintenanceHtml,maintenanceMessage}=await import(createRequire(new URL('../../apps/server/package.json',import.meta.url)).resolve('@yourworkspace/client/maintenance'));
import {enterBackgroundOperation} from '../../apps/server/src/maintenance-runtime.ts';

async function fixture(t:any,backups=false){
 const root=await mkdtemp(join(tmpdir(),'wiki-maintenance-http-')),workspace=join(root,'workspace'),webRoot=join(root,'web');
 await mkdir(workspace);await mkdir(join(webRoot,'assets'),{recursive:true});
 const script='private asset contents';await writeFile(join(webRoot,'assets','test.js'),script);await writeFile(join(webRoot,'index.html'),'<html><head></head><body>Normal application</body></html>');
 await writeFile(join(webRoot,'manifest.json'),JSON.stringify({assets:{'test.js':{type:'text/javascript',size:script.length,gzipSize:0,brSize:0}}}));
 const db=(await openDatabase(join(workspace,'database.sqlite3'))),storage=await BlobStore.open(join(workspace,'storage')),origin='https://wiki.example.test';
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga'),('member','member','Member','!','member'),('simple','simple','Simple','!','simple')"));
 const key=randomBytes(32).toString('base64url'),codec=new FernetCodec(key),configs=new SecretConfigs(codec);
 await writeFile(join(workspace,'encryption.key'),key,{mode:0o600});await writeFile(join(workspace,'installation.json'),JSON.stringify({version:1,publicUrl:origin,createdAt:Date.now()}));
 const connections=new ProviderConnections(db,configs);
 const session=(await createSession(db,'admin')),member=(await createSession(db,'member')),simple=(await createSession(db,'simple'));
 const app=(await buildApp({database:db,storage,workspacePath:workspace,webRoot,publicUrl:origin,...(backups?{contentSecrets:configs,providerConnections:connections}:{}),siteProducts:{fetch:async()=>new Response('{}',{status:503})}}));
 t.after(async()=>{await app.close();(await db.close());codec.close();await rm(root,{recursive:true,force:true});});
 const headers={origin,cookie:'yourwiki_v2_session='+session.token,'x-csrf-token':session.csrf};
 return {root,workspace,db,app,headers,session,member,simple,connections,configs};
}

test('manual maintenance denies all ordinary reads/files and provides only authenticated CSRF-protected admin recovery',async t=>{
 const {workspace,app,headers,session,member,simple}=await fixture(t);
 const control='/api/admin/maintenance';
 assert.equal((await app.inject({method:'PUT',url:control,payload:{enabled:true}})).statusCode,401);
 for(const actor of [member,simple])assert.equal((await app.inject({method:'PUT',url:control,headers:{...headers,cookie:'yourwiki_v2_session='+actor.token,'x-csrf-token':actor.csrf},payload:{enabled:true}})).statusCode,403);
 assert.equal((await app.inject({method:'PUT',url:control,headers:{...headers,'x-csrf-token':'bad'},payload:{enabled:true}})).statusCode,403);
 assert.equal(maintenanceState(workspace).active,false);
 const enabled=await app.inject({method:'PUT',url:control,headers,payload:{enabled:true}});assert.equal(enabled.statusCode,200,enabled.body);assert.deepEqual(enabled.json(),{manual:true,backup:false,active:true});
 for(const url of ['/api/account','/api/documents/private/content','/api/documents/private/previews/manifest/assets/file.png','/attachments/private/','/wopi/files/private','/assets/test.js','/api/changes','/health/','/ready/']){
  const response=await app.inject({url,headers});assert.equal(response.statusCode,503,url);assert.ok(!response.body.includes('private asset contents'));assert.equal(response.headers['cache-control'],'no-store');
 }
 for(const url of ['/','/documents/private','/settings','/folders/private']){
  const response=await app.inject({url,headers:{cookie:'yourwiki_v2_session='+member.token}});assert.equal(response.statusCode,503,url);assert.equal(response.body,maintenanceHtml);assert.ok(response.body.includes(maintenanceMessage));
 }
 const recovery=await app.inject({url:'/settings',headers});assert.equal(recovery.statusCode,503);assert.ok(recovery.body.includes('Disable manual maintenance'));assert.ok(recovery.body.includes(session.csrf));assert.ok(!recovery.body.includes('Normal application'));
 assert.equal((await app.inject({url:control,headers})).json().manual,true);
 assert.equal((await app.inject({method:'POST',url:control+'/form',headers:{cookie:headers.cookie,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({csrf:session.csrf,enabled:'false'}).toString()})).statusCode,403);
 const disabled=await app.inject({method:'POST',url:control+'/form',headers:{...headers,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({csrf:session.csrf,enabled:'false'}).toString()});assert.equal(disabled.statusCode,303,disabled.body);assert.equal(maintenanceState(workspace).active,false);
 assert.equal((await app.inject({url:'/assets/test.js',headers})).body,'private asset contents');
});

test('maintenance drains in-flight HTTP operations and denies new work until explicit resume',async t=>{
 const {workspace,app,headers,db}=await fixture(t);let finish!:()=>void,entered!:()=>void;
 const waiting=new Promise<void>(resolve=>{finish=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
 app.get('/slow',async()=>{entered();await waiting;return {completed:true};});
 const request=app.inject({url:'/slow',headers}).then(r=>r);await started;
 let finished=false;const enabling=app.inject({method:'PUT',url:'/api/admin/maintenance',headers,payload:{enabled:true}}).then(r=>{finished=true;return r;});
 await delay(50);assert.equal(maintenanceState(workspace).manual,true);assert.equal(finished,false);
 assert.equal(enterBackgroundOperation(db),null);
 assert.equal((await app.inject({url:'/assets/test.js',headers})).statusCode,503);
 finish();assert.equal((await request).statusCode,200);assert.equal((await enabling).statusCode,200);
 setManualMaintenance(workspace,false);const release=enterBackgroundOperation(db);assert.ok(release);(await release());
});

test('automatic backup hold blocks ordinary web access and retains independent manual state after success and failure',async t=>{
 const {workspace,app,headers}=await fixture(t);await app.ready();
 for(const manual of [false,true]){
  setManualMaintenance(workspace,manual);
  await withBackupPause(workspace,async()=>{
   assert.deepEqual(maintenanceState(workspace),{manual,backup:true,active:true});
   assert.equal((await app.inject({url:'/api/account',headers})).statusCode,503);
   assert.equal((await app.inject({url:'/api/admin/maintenance',headers})).json().backup,true);
  });
  assert.deepEqual(maintenanceState(workspace),{manual,backup:false,active:manual});
  await assert.rejects(withBackupPause(workspace,async()=>{throw Error('simulated failure');}),/simulated failure/);
  assert.deepEqual(maintenanceState(workspace),{manual,backup:false,active:manual});
 }
});


test('HTTP encrypted backup holds maintenance through completion, releases failure, and leaves manual mode unchanged',async t=>{
 const {root,workspace,db,app,headers,connections,configs}=await fixture(t,true),destination=join(root,'archives');await mkdir(destination);
 (await connections.create('admin',{id:'backups',provider:'local',label:'Backups',path:'/',folderId:null,config:{root:destination}}));
 (await db.prepare('UPDATE provider_backup_settings SET connection_id=? WHERE id=1').run('backups'));
 const wait=async(id:string)=>{
  const until=Date.now()+10000;for(;;){const row=(await db.prepare('SELECT state,error_code FROM provider_backups WHERE id=?').get(id)) as {state:string;error_code:string|null};if(row.state!=='running')return row;if(Date.now()>until)throw Error('Backup did not finish');await delay(20);}
 };
 for(const manual of [false,true]){
  setManualMaintenance(workspace,manual);
  const started=await app.inject({method:'POST',url:'/api/admin/backups',headers,payload:{passphrase:'synthetic test passphrase'}});assert.equal(started.statusCode,202,started.body);
  assert.equal(maintenanceState(workspace).backup,true);
  assert.equal((await app.inject({url:'/api/account',headers})).statusCode,503);
  const completed=await wait(started.json().id);assert.equal(completed.state,'confirmed',JSON.stringify(completed));
  // The result is committed before final adapter/temp cleanup releases the hold.
  for(let i=0;i<100&&maintenanceState(workspace).backup;i++)await delay(10);
  assert.deepEqual(maintenanceState(workspace),{manual,backup:false,active:manual});
 }
 setManualMaintenance(workspace,false);
 const id=((await db.prepare("SELECT id FROM provider_backups WHERE state='confirmed' ORDER BY created_at DESC LIMIT 1").get()) as {id:string}).id;
 const verified=await app.inject({method:'POST',url:'/api/admin/backups/'+id+'/verify',headers,payload:{passphrase:'synthetic test passphrase'}});assert.equal(verified.statusCode,200,verified.body);assert.equal(verified.json().restoredToIsolatedCopy,true);
 const unsafe=join(workspace,'unsafe');await mkdir(unsafe);(await db.prepare('UPDATE provider_connections SET encrypted_config=?,revision=revision+1 WHERE id=?').run(configs.encrypt({root:unsafe}),'backups'));
 setManualMaintenance(workspace,true);const failed=await app.inject({method:'POST',url:'/api/admin/backups',headers,payload:{passphrase:'synthetic test passphrase'}});assert.equal(failed.statusCode,202,failed.body);assert.equal((await wait(failed.json().id)).error_code,'BACKUP_DESTINATION_UNSAFE');for(let i=0;i<100&&maintenanceState(workspace).backup;i++)await delay(10);assert.deepEqual(maintenanceState(workspace),{manual:true,backup:false,active:true});
});

test('enabling maintenance closes a live event stream so draining does not stall',async t=>{
 const {app,headers,workspace}=await fixture(t);await app.listen({host:'127.0.0.1',port:0});
 const address=app.server.address();assert.ok(address&&typeof address!=='string');const base='http://127.0.0.1:'+address.port;
 const response=await fetch(base+'/api/changes',{headers:{cookie:headers.cookie}});assert.equal(response.status,200);assert.ok(response.body);
 const reader=response.body.getReader(),first=await reader.read();assert.match(new TextDecoder().decode(first.value),/event: ready/);
 const enabled=await app.inject({method:'PUT',url:'/api/admin/maintenance',headers,payload:{enabled:true}});assert.equal(enabled.statusCode,200,enabled.body);assert.equal(maintenanceState(workspace).manual,true);
 try{await reader.cancel();}catch{/* The server intentionally closed the stream. */}
});


test('site settings keep maintenance available without installing or running service plugins',async t=>{
 const {app,headers}=await fixture(t,true);
 await app.ready();
 for(const [method,url] of [['GET','/api/admin/plugins'],['POST','/api/admin/plugins'],['GET','/api/admin/plugins/:id/source'],['POST','/api/admin/plugins/:id/execute'],['PUT','/api/admin/plugins/:id'],['DELETE','/api/admin/plugins/:id']] as const){
  assert.equal(app.hasRoute({method,url}),false,`${method} ${url}`);
 }
 assert.equal((await app.inject({url:'/api/admin/maintenance',headers})).statusCode,200);
});
