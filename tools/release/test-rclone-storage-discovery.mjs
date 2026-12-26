import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../../apps/server/src/database.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {DocumentService} from '../../apps/server/src/documents.ts';
import {buildApp} from '../../apps/server/src/app.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {ChangeFeed} from '../../apps/server/src/change-feed.ts';
import {RcloneStorageWorker} from '../../apps/server/src/rclone/storage-worker.ts';

const payload=Buffer.from('synthetic Office payload');
const entry=(id,path)=>({
 ID:id,Path:path,Name:path,Size:payload.length,IsDir:false,
 MimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
 ModTime:'2026-12-02T00:00:00Z',Hashes:{md5:createHash('md5').update(payload).digest('hex')},
});
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'wiki-storage-discovery-'));
 const db=(await openDatabase(join(root,'database.sqlite3'))),store=await BlobStore.open(join(root,'storage'));
 (await db.exec(`
  INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('u','u','Synthetic Owner','!','giga');
  INSERT INTO groups(id,name) VALUES('g','Synthetic Group');
  INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at) VALUES('drive','google','Synthetic Drive','encrypted',1,1);
  INSERT INTO rclone_drive_mounts(connection_id,binary_path,config_path,mount_path,staging_path) VALUES('drive','/bin/false','/config','/mount','/stage');
  INSERT INTO google_storage_mounts(connection_id,actor_id,group_id,connection_revision) VALUES('drive','u','g',1);
  INSERT INTO provider_mounts(connection_id,folder_id,path) VALUES('drive',NULL,'/');
 `));
 const entries=[],operations=[],client={
  runtime:{binary:'/bin/false',config:'/config',mount:root,staging:join(root,'stage')},
  check(){},async list(){operations.push('list');return structuredClone(entries);},
  async refresh(path){operations.push('refresh:'+path);},
  async stat(path){operations.push('stat:'+path);return structuredClone(entries.find(e=>e.Path===path));},
  async upload(){throw Error('Unexpected remote write');},
  async* exportNative(){throw Error('Native export must remain explicit');},
 };
 (await db.prepare('UPDATE rclone_drive_mounts SET mount_path=?,staging_path=?').run(root,client.runtime.staging));
 const worker=new RcloneStorageWorker(db,store,{createClient:()=>client});
 const app=(await buildApp({database:db,storage:store,publicUrl:'https://wiki.example.test'}));
 t.after(async()=>{await app.close();(await db.close());await rm(root,{recursive:true,force:true});});
 const session=(await createSession(db,'u')),headers={cookie:'yourwiki_v2_session='+session.token};
 return {root,db,store,entries,operations,client,worker,app,headers,token:session.token};
}

test('discovery imports a fresh binary through the verified mount into the library API and skips native exports',async t=>{
 const f=await fixture(t),office=entry('office','New.docx');
 const native={...entry('native','Native.docx'),MimeType:'application/vnd.google-apps.document',Size:-1,Hashes:{}};
 f.entries.push(native,office);await writeFile(join(f.root,office.Path),payload);
 const signals=[],feed=new ChangeFeed(f.db);
 t.after(async ()=>(await feed.close()));
 (await feed.subscribe(f.token,event=>{signals.push(event);return true;},()=>{}));
 const started=performance.now();
 assert.equal(await f.worker.runOnce(),'scanned');
 (await feed.tick());
 const importedId=(await f.db.prepare("SELECT document_id FROM provider_source_bindings WHERE reference='office'").get()).document_id;
 assert(signals.some(event=>event.type==='documents'&&event.documentIds.includes(importedId)));
 const response=await f.app.inject({url:'/api/library',headers:f.headers});
 const elapsedMs=performance.now()-started;
 assert.equal(response.statusCode,200);
 assert.deepEqual(response.json().items.map(item=>item.title),['New.docx']);
 assert.equal((await f.db.prepare('SELECT reference FROM provider_source_bindings').get()).reference,'office');
 assert.equal((await f.db.prepare('SELECT COUNT(*) n FROM rclone_native_queue').get()).n,0);
 assert.deepEqual(f.operations,['list','refresh:New.docx','stat:New.docx']);
 console.info(JSON.stringify({syntheticDiscoveryToLibraryMs:Math.round(elapsedMs),remote:'fake metadata and local mount bytes'}));
 assert(elapsedMs<30000);
});

test('outgoing upload backlog yields after one slow upload so the next scan can discover a new file',async t=>{
 const f=await fixture(t),docs=new DocumentService(f.db,f.store);
 for(const title of ['OutA.docx','OutB.docx'])await docs.create({userId:'u',groupId:'g',parentId:null,title,format:'docx'},(async function*(){yield payload;})());
 let elapsed=0,uploads=0;
 t.mock.method(performance,'now',()=>elapsed);
 f.client.upload=async(_local,path)=>{
  uploads++;elapsed+=6000;
  const remote=entry('out'+uploads,path);f.entries.push(remote);return remote;
 };
 assert.equal(await f.worker.runOnce(),'scanned');
 assert.equal(uploads,1);
 assert.equal((await f.db.prepare("SELECT COUNT(*) n FROM google_storage_exports WHERE state!='confirmed'").get()).n,1);
 const incoming=entry('incoming','Incoming.docx');f.entries.push(incoming);
 await writeFile(join(f.root,incoming.Path),payload);
 (await f.db.prepare('UPDATE rclone_drive_mounts SET next_scan_at=0').run());
 assert.equal(await f.worker.runOnce(),'scanned');
 assert((await f.db.prepare("SELECT 1 FROM provider_source_bindings WHERE reference='incoming'").get()));
 assert.equal(uploads,1);
});

test('library shows one newest GIF, reads by ID and keeps prior bindings when winner changes',async t=>{
 const f=await fixture(t),path='81.gif',copies=[];
 await writeFile(join(f.root,path),'wrong mounted version');
 f.client.command=async args=>{
  assert.deepEqual(args.slice(0,3),['backend','copyid','drive:']);
  copies.push(args[3]);await writeFile(args[4],payload);
 };
 f.client.latestFile=async()=>f.entries[0];
 for(const [id,other] of [['old','new'],['new','old'],['old','new']]){
  f.entries[0]={...entry(id,path),MimeType:'image/gif',ShadowedIds:[other]};
  (await f.db.prepare('UPDATE rclone_drive_mounts SET next_scan_at=0').run());
  assert.equal(await f.worker.runOnce(),'scanned');
  const response=await f.app.inject({url:'/api/library',headers:f.headers});
  assert.equal(response.statusCode,200);
  assert.deepEqual(response.json().items.map(item=>item.title),[path]);
  const binding=(await f.db.prepare('SELECT document_id FROM provider_source_bindings WHERE reference=?').get(id));
  assert.equal(response.json().items[0].id,binding.document_id);
 }
 assert.deepEqual(copies,['old','new']);
});

test('a different winner during copy discards the staged bytes and creates no stale binding',async t=>{
 const f=await fixture(t),first={...entry('first','81.gif'),MimeType:'image/gif',ShadowedIds:['second']};
 f.entries.push(first);
 let staged;
 f.client.command=async args=>{staged=args[4];await writeFile(staged,payload);};
 f.client.latestFile=async()=>({...first,ID:'second',ShadowedIds:['first']});
 assert.equal(await f.worker.runOnce(),'scanned');
 assert.ok(staged);
 assert.equal((await f.db.prepare('SELECT COUNT(*) n FROM provider_source_bindings').get()).n,0);
 const {stat}=await import('node:fs/promises');
 await assert.rejects(stat(staged),{code:'ENOENT'});
});

test('failed replacement retains the previous link, deletion and rename do not resurrect duplicate rows',async t=>{
 const f=await fixture(t),path='81.gif';
 const gif=(id,other)=>({...entry(id,path),MimeType:'image/gif',...(other?{ShadowedIds:[other]}:{})});
 f.client.latestFile=async()=>f.entries[0];
 let fail=false;
 f.client.command=async args=>{
  if(fail)throw Error('offline');
  await writeFile(args[4],payload);
 };
 async function scan(...entries){
  f.entries.splice(0,f.entries.length,...entries);
  (await f.db.prepare('UPDATE rclone_drive_mounts SET next_scan_at=0').run());
  const worker=new RcloneStorageWorker(f.db,f.store,{createClient:()=>f.client});
  assert.equal(await worker.runOnce(),'scanned');
  const response=await f.app.inject({url:'/api/library',headers:f.headers});
  assert.equal(response.statusCode,200,response.body);
  return response.json().items.map(i=>i.id);
 }
 const [old]=await scan(gif('A','B'));
 assert.ok(old);
 (await f.db.prepare("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('outside','outside','Other','!','member')").run());
 const other={cookie:'yourwiki_v2_session='+(await createSession(f.db,'outside')).token};
 const link=async (headers=f.headers)=>(await f.app.inject({url:'/api/documents/'+old,headers}));
 assert.equal((await link(other)).statusCode,404);
 fail=true;
 assert.deepEqual(await scan(gif('B','A')),[old]);
 assert.equal((await link()).statusCode,200);
 assert.equal((await f.db.prepare('SELECT reference FROM rclone_drive_entries').get()).reference,'A');
 fail=false;
 const [current]=await scan(gif('B','A'));
 assert.ok(current&&current!==old);
 assert.equal((await link()).statusCode,200);
 assert.deepEqual(await scan(gif('B')),[current]);
 assert.equal((await link(other)).statusCode,404);
 assert.deepEqual(await scan(gif('B')),[current]);
 assert.deepEqual(new Set(await scan(gif('B'),{...gif('A'),Path:'old.gif',Name:'old.gif'})),new Set([old,current]));
});

test('Drive GIFs with SHA-256 enter the library without downloads or background conversion',async t=>{
 const f=await fixture(t);
 const {RcloneOriginalStore,originalMetadataReferences}=await import('../../apps/server/src/storage/rclone-originals.ts');
 const store=new RcloneOriginalStore(join(f.root,'storage'),f.store,async()=>{throw Error('unexpected download')});
 const worker=new RcloneStorageWorker(f.db,store,{createClient:()=>f.client});
 const digest=createHash('sha256').update(payload).digest('hex');
 for(const id of ['one','two']){
  const gif={...entry(id,id+'.gif'),MimeType:'image/gif'};
  gif.Hashes.sha256=digest;
  if(id==='two')gif.ShadowedIds=['older'];
  f.entries.push(gif);
 }
 assert.equal(await worker.runOnce(),'scanned');
 assert.deepEqual(f.operations,['list']);
 const res=await f.app.inject({url:'/api/library',headers:f.headers});
 assert.equal(res.statusCode,200,res.body);
 assert.deepEqual(res.json().items.map(i=>i.title).sort(),['one.gif','two.gif']);
 assert.equal((await f.db.prepare('SELECT count(*) n FROM documents WHERE preview_job_id IS NOT NULL').get()).n,0);
 assert.equal((await (await originalMetadataReferences(f.db)).get(digest)),payload.length);
});

test('lazy GIF reads use exact IDs and bounded checks, cache reuse, old links and revoked connections',async t=>{
 const f=await fixture(t),path='81.gif';
 const {RcloneOriginalStore,originalResolver}=await import('../../apps/server/src/storage/rclone-originals.ts');
 const {RcloneClient}=await import('../../apps/server/src/rclone/client.ts');
 const {buffer}=await import('node:stream/consumers');
 if(f.db.dialect==='postgres'){
  (await f.db.exec("CREATE TABLE yourwiki_workspace_binding(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL); INSERT INTO yourwiki_workspace_binding VALUES('workspace','fixture')"));
  await writeFile(join(f.root,'installation.json'),JSON.stringify({workspaceId:'fixture'}));
 }
 const content={A:Buffer.from('GIF89a-first'),B:Buffer.from('GIF89a-last')};
 const files=Object.entries(content).map(([id,bytes])=>({...entry(id,path),Size:bytes.length,MimeType:'image/gif',
  ModTime:id==='A'?'2026-01-01T00:00:00Z':'2026-02-01T00:00:00Z',
  Hashes:{sha256:createHash('sha256').update(bytes).digest('hex'),md5:createHash('md5').update(bytes).digest('hex')}}));
 const calls=[];
 let listed=files.slice(0,1);
 const client={directories:new Map(),latestFile:RcloneClient.prototype.latestFile,async command(args,scope){
  await scope.check();
  if(args[0]==='lsjson'){
   assert.equal(args[1],'drive:');
   assert.equal(args[args.indexOf('--include')+1],'/81.gif');
   assert.equal(args[args.indexOf('--max-depth')+1],'1');
   assert(!args.includes('--recursive'));
   calls.push('check');return JSON.stringify(listed);
  }
  assert.deepEqual(args.slice(0,3),['backend','copyid','drive:']);
  calls.push('copy:'+args[3]);await writeFile(args[4],content[args[3]]);
 }};
 const resolver=originalResolver(join(f.root,'database.sqlite3'),{createClient:()=>client});
 const store=new RcloneOriginalStore(join(f.root,'storage'),f.store,resolver);
 const worker=new RcloneStorageWorker(f.db,store,{createClient:()=>f.client});
 f.entries.push(files[0]);
 assert.equal(await worker.runOnce(),'scanned');
 assert.deepEqual(calls,[]);
 const read=async file=>(await buffer(await store.read(file.Hashes.sha256)));
 assert.deepEqual(await read(files[0]),content.A);
 assert.deepEqual(calls.splice(0),['check','copy:A','check','check']);
 assert.deepEqual(await read(files[0]),content.A);
 assert.deepEqual(calls.splice(0),['check','check']);
 listed=files;f.entries[0]={...files[1],ShadowedIds:['A']};
 f.client.command=client.command;f.client.latestFile=client.latestFile.bind(client);
 (await f.db.prepare('UPDATE rclone_drive_mounts SET next_scan_at=0').run());
 assert.equal(await worker.runOnce(),'scanned');
 assert.deepEqual(await read(files[1]),content.B);
 assert.deepEqual(await read(files[0]),content.A);
 (await f.db.prepare("UPDATE provider_connections SET enabled=0 WHERE id='drive'").run());
 await assert.rejects(read(files[0]));
});
