import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../../apps/server/src/database.ts';
import {AccessService} from '../../apps/server/src/access.ts';
import {pendingRcloneImports} from '../../apps/server/src/rclone/storage-worker.ts';
import {officeOnly,activateOfficeOnly} from '../../apps/server/src/rclone/cutover-policy.ts';
const native={ID:'native',Path:'Test.docx',Name:'Test',Size:-1,IsDir:false,MimeType:'application/vnd.google-apps.document',Hashes:{},ModTime:'2026-11-23T00:00:00Z'};
const binary={...native,ID:'office',Name:'Test.docx',Size:1,MimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',Hashes:{md5:'a'.repeat(32)}};
test('ordinary imports skip native objects before and after explicit office-only cutover',()=>{
 const entries=[...Array.from({length:40},(_,i)=>({...native,ID:'n'+i})),binary];
 assert.deepEqual(pendingRcloneImports(entries,()=>false,new Map(),0).map(e=>e.ID),['office']);
});
function fixture(t){const db=openDatabase(':memory:');t.after(()=>db.close());db.exec(`
 INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('u','u','User','!','giga');
 INSERT INTO groups(id,name) VALUES('g','Group');
 INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at) VALUES('drive','google','Drive','encrypted',1,1),('other','google','Other','encrypted',1,1);
 INSERT INTO rclone_drive_mounts(connection_id,binary_path,config_path,mount_path,staging_path) VALUES('drive','/bin/false','/config','/mount','/stage');
 INSERT INTO resources(id,kind,owner_id,group_id) VALUES('doc','document','u','g');
 INSERT INTO documents(id,title,format,local_revision,provider_revision,created_at) VALUES('doc','Test','docx',1,1,1);
 INSERT INTO document_versions(document_id,revision,digest,size,author_id,created_at) VALUES('doc',1,'${'a'.repeat(64)}',1,'u',1);
 INSERT INTO provider_source_bindings(document_id,connection_id,reference,fingerprint,confirmed_revision,created_at) VALUES('doc','drive','native','["rclone-drive-native-v1","native"]',1,1);
 `);return db;}
test('activation is scoped, invalidates cached access even for admins, and is repeatable',t=>{
 const db=fixture(t),access=new AccessService(db);
 assert.equal(access.allows('u','doc','read'),true);assert.equal(officeOnly(db,'drive'),false);
 activateOfficeOnly(db,'drive');assert.equal(officeOnly(db,'drive'),true);assert.equal(officeOnly(db,'other'),false);
 assert.equal(access.allows('u','doc','read'),false);assert.equal(access.allows('u','doc','write'),false);
 activateOfficeOnly(db,'drive');assert.equal(db.prepare('SELECT COUNT(*) n FROM rclone_cutovers').get().n,1);
 assert.equal(db.prepare("SELECT trashed FROM resources WHERE id='doc'").get().trashed,0);
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});
test('invalid or busy connections cannot activate',t=>{
 const db=fixture(t);assert.throws(()=>activateOfficeOnly(db,'missing'));
 db.prepare("INSERT INTO worker_slots VALUES('native-migration','busy',?)").run(Date.now()+60000);
 assert.throws(()=>activateOfficeOnly(db,'drive'),{code:'PROVIDER_CONFLICT'});
 assert.equal(officeOnly(db,'drive'),false);
});
import {cutoverReport} from '../../apps/server/src/rclone/cutover.ts';
import {rcloneFingerprint} from '../../apps/server/src/rclone/client.ts';
function reportingFixture(t){const db=fixture(t);db.exec(`INSERT INTO google_storage_mounts(connection_id,actor_id,group_id,connection_revision) VALUES('drive','u','g',1);INSERT INTO provider_mounts(connection_id,folder_id,path) VALUES('drive',NULL,'/');`);db.prepare("UPDATE provider_source_bindings SET fingerprint=? WHERE document_id='doc'").run(rcloneFingerprint(native));return db;}
test('plan is read-only and identifies existing originals needing migration',t=>{
 const db=reportingFixture(t),changes=db.prepare('SELECT total_changes() n').get().n;db.pragma('query_only=ON');
 const report=cutoverReport(db,'drive',[native,binary]);assert.equal(report.items[0].status,'migrate');assert.equal(report.canActivate,false);
 assert.equal(db.prepare('SELECT total_changes() n').get().n,changes);db.pragma('query_only=OFF');
 assert.throws(()=>cutoverReport(db,'drive',[native],['native']),{code:'PROVIDER_INVALID_REFERENCE'});
 const sheet={...native,MimeType:'application/vnd.google-apps.spreadsheet'};
 assert.equal(cutoverReport(db,'drive',[sheet],['native']).items[0].status,'excluded');
});
function migrated(db){
 db.prepare(`INSERT INTO rclone_native_migrations(document_id,connection_id,original_reference,original_fingerprint,base_revision,digest,size,path,destination_reference,destination_fingerprint,committed_at) VALUES('doc','drive','native',?,1,?,1,'Test.docx','office',?,1)`).run(rcloneFingerprint(native),'a'.repeat(64),rcloneFingerprint(binary));
 db.prepare("UPDATE provider_source_bindings SET reference='office',fingerprint=? WHERE document_id='doc'").run(rcloneFingerprint(binary));
}
test('plan detects both-side edits; retains target-only changes; refreshes source-only changes',t=>{
 const db=reportingFixture(t);migrated(db);
 assert.equal(cutoverReport(db,'drive',[native,binary]).canActivate,true);
 const changedNative={...native,ModTime:'2026-11-24T00:00:00Z'},changedOffice={...binary,ModTime:'2026-11-24T00:00:00Z'};
 assert.equal(cutoverReport(db,'drive',[changedNative,binary]).items[0].status,'refresh');
 assert.equal(cutoverReport(db,'drive',[changedNative,changedOffice]).items[0].status,'both_changed');
 assert.equal(cutoverReport(db,'drive',[native,changedOffice]).items[0].status,'sync_required');
 db.prepare("UPDATE provider_source_bindings SET fingerprint=? WHERE document_id='doc'").run(rcloneFingerprint(changedOffice));
 const report=cutoverReport(db,'drive',[native,changedOffice]);assert.equal(report.items[0].status,'target_changed');assert.equal(report.canActivate,true);
});
test('excluded migrated spreadsheets disappear without trashing/deleting remote or local objects',t=>{
 const db=reportingFixture(t);migrated(db);
 db.prepare("INSERT INTO rclone_cutover_exclusions VALUES('drive','native')").run();
 const access=new AccessService(db);assert.equal(access.allows('u','doc','read'),true);
 activateOfficeOnly(db,'drive');assert.equal(access.allows('u','doc','read'),false);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM documents').get().n,1);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM rclone_native_migrations').get().n,1);
});
import {IngressScheduler} from '../../apps/server/src/providers/ingress-scheduler.ts';
import {ingressContext} from '../../apps/server/src/providers/ingress-guards.ts';
test('hidden natives cannot be scheduled or read by an already queued background ingress job',t=>{
 const db=fixture(t);assert.equal(ingressContext(db,'doc').connection_id,'drive');activateOfficeOnly(db,'drive');
 assert.equal(new IngressScheduler(db).tick().queued,0);assert.throws(()=>ingressContext(db,'doc'),{code:'INGRESS_SCOPE_CHANGED'});
});
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
test('office-only policy and its ACL effect survive reopening the persisted database',async t=>{
 const root=await mkdtemp(join(tmpdir(),'wiki-cutover-restart-'));t.after(()=>rm(root,{recursive:true,force:true}));const db=fixture(t);activateOfficeOnly(db,'drive');const path=join(root,'database.sqlite3');await db.backup(path);const reopened=openDatabase(path);try{assert.equal(officeOnly(reopened,'drive'),true);assert.equal(new AccessService(reopened).allows('u','doc','read'),false);assert.equal(new IngressScheduler(reopened).tick().queued,0);}finally{reopened.close();}
});
