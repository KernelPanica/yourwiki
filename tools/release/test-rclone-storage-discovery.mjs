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
 const db=openDatabase(join(root,'database.sqlite3')),store=await BlobStore.open(join(root,'storage'));
 db.exec(`
  INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('u','u','Synthetic Owner','!','giga');
  INSERT INTO groups(id,name) VALUES('g','Synthetic Group');
  INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at) VALUES('drive','google','Synthetic Drive','encrypted',1,1);
  INSERT INTO rclone_drive_mounts(connection_id,binary_path,config_path,mount_path,staging_path) VALUES('drive','/bin/false','/config','/mount','/stage');
  INSERT INTO google_storage_mounts(connection_id,actor_id,group_id,connection_revision) VALUES('drive','u','g',1);
  INSERT INTO provider_mounts(connection_id,folder_id,path) VALUES('drive',NULL,'/');
 `);
 const entries=[],operations=[],client={
  runtime:{binary:'/bin/false',config:'/config',mount:root,staging:join(root,'stage')},
  check(){},async list(){operations.push('list');return structuredClone(entries);},
  async refresh(path){operations.push('refresh:'+path);},
  async stat(path){operations.push('stat:'+path);return structuredClone(entries.find(e=>e.Path===path));},
  async upload(){throw Error('Unexpected remote write');},
  async* exportNative(){throw Error('Native export must remain explicit');},
 };
 db.prepare('UPDATE rclone_drive_mounts SET mount_path=?,staging_path=?').run(root,client.runtime.staging);
 const worker=new RcloneStorageWorker(db,store,{createClient:()=>client});
 const app=buildApp({database:db,storage:store,publicUrl:'https://wiki.example.test'});
 t.after(async()=>{await app.close();db.close();await rm(root,{recursive:true,force:true});});
 const session=createSession(db,'u'),headers={cookie:'yourwiki_v2_session='+session.token};
 return {root,db,store,entries,operations,client,worker,app,headers,token:session.token};
}

test('discovery imports a fresh binary through the verified mount into the library API and skips native exports',async t=>{
 const f=await fixture(t),office=entry('office','New.docx');
 const native={...entry('native','Native.docx'),MimeType:'application/vnd.google-apps.document',Size:-1,Hashes:{}};
 f.entries.push(native,office);await writeFile(join(f.root,office.Path),payload);
 const signals=[],feed=new ChangeFeed(f.db);
 t.after(()=>feed.close());
 feed.subscribe(f.token,event=>{signals.push(event);return true;},()=>{});
 const started=performance.now();
 assert.equal(await f.worker.runOnce(),'scanned');
 feed.tick();
 const importedId=f.db.prepare("SELECT document_id FROM provider_source_bindings WHERE reference='office'").get().document_id;
 assert(signals.some(event=>event.type==='documents'&&event.documentIds.includes(importedId)));
 const response=await f.app.inject({url:'/api/library',headers:f.headers});
 const elapsedMs=performance.now()-started;
 assert.equal(response.statusCode,200);
 assert.deepEqual(response.json().items.map(item=>item.title),['New.docx']);
 assert.equal(f.db.prepare('SELECT reference FROM provider_source_bindings').get().reference,'office');
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM rclone_native_queue').get().n,0);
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
 assert.equal(f.db.prepare("SELECT COUNT(*) n FROM google_storage_exports WHERE state!='confirmed'").get().n,1);
 const incoming=entry('incoming','Incoming.docx');f.entries.push(incoming);
 await writeFile(join(f.root,incoming.Path),payload);
 f.db.prepare('UPDATE rclone_drive_mounts SET next_scan_at=0').run();
 assert.equal(await f.worker.runOnce(),'scanned');
 assert(f.db.prepare("SELECT 1 FROM provider_source_bindings WHERE reference='incoming'").get());
 assert.equal(uploads,1);
});
