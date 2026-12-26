import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../../apps/server/src/database.ts';
import {AccessService} from '../../apps/server/src/access.ts';
import {pendingRcloneImports} from '../../apps/server/src/rclone/storage-worker.ts';
const native={ID:'native',Path:'Test.docx',Name:'Test',Size:-1,IsDir:false,MimeType:'application/vnd.google-apps.document',Hashes:{},ModTime:'2026-11-23T00:00:00Z'};
const binary={...native,ID:'office',Name:'Test.docx',Size:1,MimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',Hashes:{md5:'a'.repeat(32)}};
test('ordinary imports skip native objects and retain Office files',()=>{
 const entries=[...Array.from({length:40},(_,i)=>({...native,ID:'n'+i})),binary];
 assert.deepEqual(pendingRcloneImports(entries,()=>false,new Map(),0).map(e=>e.ID),['office']);
});
async function fixture(t,reference="native"){const db=(await openDatabase(':memory:'));t.after(async ()=>(await db.close()));(await db.exec(`
 INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('u','u','User','!','giga');
 INSERT INTO groups(id,name) VALUES('g','Group');
 INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at) VALUES('drive','google','Drive','encrypted',1,1),('other','google','Other','encrypted',1,1);
 INSERT INTO rclone_drive_mounts(connection_id,binary_path,config_path,mount_path,staging_path) VALUES('drive','/bin/false','/config','/mount','/stage');
 INSERT INTO resources(id,kind,owner_id,group_id) VALUES('doc','document','u','g');
 INSERT INTO documents(id,title,format,local_revision,provider_revision,created_at) VALUES('doc','Test','docx',1,1,1);
 INSERT INTO document_versions(document_id,revision,digest,size,author_id,created_at) VALUES('doc',1,'${'a'.repeat(64)}',1,'u',1);
 INSERT INTO provider_source_bindings(document_id,connection_id,reference,fingerprint,confirmed_revision,created_at) VALUES('doc','drive','${reference}','["rclone-drive-native-v1","native"]',1,1);
 `));return db;}
import {IngressScheduler} from '../../apps/server/src/providers/ingress-scheduler.ts';
import {ingressContext} from '../../apps/server/src/providers/ingress-guards.ts';
test('hidden natives cannot be scheduled or read by an already queued background ingress job',async t=>{
 const db=(await fixture(t));assert.equal((await ingressContext(db,'doc')).connection_id,'drive');(await db.prepare('INSERT INTO rclone_cutovers VALUES(?,?)').run('drive',1));
 assert.equal((await new IngressScheduler(db).tick()).queued,0);await assert.rejects(async ()=>(await ingressContext(db,'doc')),{code:'INGRESS_SCOPE_CHANGED'});
});
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
test('legacy visibility and its ACL effect survive reopening the persisted database',async t=>{
 const root=await mkdtemp(join(tmpdir(),'wiki-cutover-restart-'));t.after(async ()=>(await rm(root,{recursive:true,force:true})));const db=(await fixture(t));(await db.prepare('INSERT INTO rclone_cutovers VALUES(?,?)').run('drive',1));const path=join(root,'database.sqlite3');await db.backup(path);const reopened=(await openDatabase(path));try{assert.equal((await new AccessService(reopened).allows('u','doc','read')),false);assert.equal((await new IngressScheduler(reopened).tick()).queued,0);}finally{(await reopened.close());}
});
test('legacy exclusions hide migrated documents without deleting their Office copies',async t=>{
 const db=(await fixture(t,'office'));
 (await db.prepare(`INSERT INTO rclone_native_migrations(document_id,connection_id,original_reference,original_fingerprint,base_revision,digest,size,path,destination_reference,destination_fingerprint,committed_at) VALUES('doc','drive','native','original',1,?,1,'Test.docx','office','office-fingerprint',1)`).run('a'.repeat(64)));
 (await db.prepare("INSERT INTO rclone_cutover_exclusions VALUES('drive','native')").run());
 (await db.prepare("INSERT INTO rclone_cutovers VALUES('drive',1)").run());
 assert.equal((await new AccessService(db).allows('u','doc','read')),false);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM documents').get()).n,1);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM rclone_native_migrations').get()).n,1);
});

import {RcloneStorageWorker} from '../../apps/server/src/rclone/storage-worker.ts';
import {rcloneFingerprint} from '../../apps/server/src/rclone/client.ts';
test('only an unchanged, recently observed periodic check can skip a new job',async t=>{
 const db=(await fixture(t,'office')),now=100000;
 (await db.prepare('UPDATE provider_source_bindings SET fingerprint=?').run(rcloneFingerprint(binary)));
 (await db.prepare('UPDATE rclone_drive_mounts SET scanned_at=?').run(now));
 (await db.prepare("INSERT INTO rclone_drive_entries VALUES('drive','office','Test.docx',?,1)").run(JSON.stringify(binary)));
 const scheduler=new IngressScheduler(db,RcloneStorageWorker.unchanged);
 assert.equal((await scheduler.tick(1)).queued,1);
 assert.equal((await scheduler.tick(now)).queued,0);
 assert.equal((await db.prepare('SELECT state FROM jobs').get()).state,'queued');
 (await db.exec("UPDATE jobs SET state='succeeded'"));
 assert.equal((await scheduler.tick(now)).queued,0);
 const fresh=async ()=>(await RcloneStorageWorker.unchanged(db,['doc'],now)).has('doc');
 assert.ok((await fresh()));
 assert.equal((await RcloneStorageWorker.unchanged(db,['doc'],now+60001)).size,0);
 for(const sql of ["UPDATE rclone_drive_entries SET seen_at=0","UPDATE rclone_drive_entries SET metadata='{}'","UPDATE rclone_drive_mounts SET error_code='PROVIDER_UNAVAILABLE'","UPDATE rclone_drive_mounts SET scanned_at=100001"]){
  (await db.exec('SAVEPOINT variant'));(await db.exec(sql));assert.equal((await fresh()),false);(await db.exec('ROLLBACK TO variant; RELEASE variant'));
 }
 (await db.prepare('UPDATE rclone_drive_entries SET metadata=?').run(JSON.stringify({...binary,Size:2})));
 assert.equal((await scheduler.tick(now)).queued,1);
 assert.equal((await db.prepare('SELECT count(*) AS n FROM jobs').get()).n,2);
});
