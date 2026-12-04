import {JobQueue} from '../../apps/server/src/jobs.ts';
import {DeliveryAttempts} from '../../apps/server/src/providers/delivery-attempts.ts';
import {test} from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {openDatabase} from '../../apps/server/src/database.ts';import {BlobStore} from '../../apps/server/src/storage/blobs.ts';import {DocumentService} from '../../apps/server/src/documents.ts';import {blankOfficeSource} from '../../apps/server/src/office/blank.ts';import {bindExistingSource} from '../../apps/server/src/providers/source-bindings.ts';import {NativeMigration} from '../../apps/server/src/rclone/native-migration.ts';import {rcloneFingerprint} from '../../apps/server/src/rclone/client.ts';import {cutoverReport,prepareCutover} from '../../apps/server/src/rclone/cutover.ts';import {activateOfficeOnly} from '../../apps/server/src/rclone/cutover-policy.ts';
async function fixture(t,format='docx'){
 const root=await mkdtemp(join(tmpdir(),'wiki-cutover-prepare-')),db=openDatabase(join(root,'database.sqlite3')),store=await BlobStore.open(join(root,'storage'));
 t.after(async()=>{db.close();await rm(root,{recursive:true,force:true});});
 db.exec(`INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('u','u','User','!','giga');INSERT INTO groups(id,name) VALUES('g','Group');INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at) VALUES('drive','google','Drive','encrypted',1,1);INSERT INTO rclone_drive_mounts(connection_id,binary_path,config_path,mount_path,staging_path) VALUES('drive','/bin/false','/config','/mount','/stage');INSERT INTO google_storage_mounts(connection_id,actor_id,group_id,connection_revision) VALUES('drive','u','g',1);INSERT INTO provider_mounts(connection_id,folder_id,path) VALUES('drive',NULL,'/');`);
 const data=await blankOfficeSource(format),docs=new DocumentService(db,store),original={ID:'native',Path:'Test.'+format,Name:'Test',Size:-1,IsDir:false,MimeType:'application/vnd.google-apps.'+({docx:'document',xlsx:'spreadsheet',pptx:'presentation'}[format]),Hashes:{},ModTime:'2026-11-23T00:00:00Z'},entries=[original];let uploads=0;
 const client={runtime:{binary:'/unused',config:'/unused',mount:root,staging:join(root,'staging')},check(){},async list(){return entries;},async stat(path){const e=entries.find(e=>e.Path===path);assert(e);return structuredClone(e);},async*exportNative(){yield data;},async upload(_local,path,_scope,immutable){assert.equal(immutable,true);uploads++;const target={ID:'office',Path:path,Name:path,Size:data.length,IsDir:false,MimeType:'application/octet-stream',Hashes:{md5:createHash('md5').update(data).digest('hex')},ModTime:'2026-11-23T00:00:00Z'};entries.push(target);return target;}};
 const scope={check(){}},create=async()=>{const blob=await store.put((async function*(){yield data;})(),{maxBytes:4*1024**3});const created=docs.commitPreparedCreate({localOnly:true,userId:'u',groupId:'g',parentId:null,title:'Test',format},blob);bindExistingSource(db,{documentId:created.documentId,connectionId:'drive',reference:'native',fingerprint:rcloneFingerprint(original),confirmedRevision:1,confirmedDigest:blob.digest,confirmedSize:blob.size,now:Date.now()});return created.documentId;};
 return {db,store,client,scope,entries,original,create,get uploads(){return uploads;}};
}
test('fresh native without a copy is imported once and migration preserves its stable Wiki identity',async t=>{
 const f=await fixture(t);await prepareCutover(f.db,f.store,'drive',f.client,f.scope,f.entries);const id=f.db.prepare('SELECT document_id FROM rclone_native_migrations').get().document_id;
 assert.equal(f.uploads,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM documents').get().n,1);assert.equal(cutoverReport(f.db,'drive',f.entries).canActivate,true);
 await prepareCutover(f.db,f.store,'drive',f.client,f.scope,f.entries);assert.equal(f.uploads,1);assert.equal(f.db.prepare('SELECT id FROM documents').get().id,id);
 activateOfficeOnly(f.db,'drive');await assert.rejects(prepareCutover(f.db,f.store,'drive',f.client,f.scope,f.entries),{code:'SOURCE_SAVE_UNSUPPORTED'});
});
test('source-only edits queue a revision of the same target, await delivery and remain idempotent',async t=>{
 const f=await fixture(t),id=await f.create();await new NativeMigration(f.db,f.store).migrate(id,f.client,f.scope,f.entries);f.original.ModTime='2026-11-24T00:00:00Z';
 const report=await prepareCutover(f.db,f.store,'drive',f.client,f.scope,f.entries);
 assert.equal(report.items[0].status,'pending');assert.equal(report.canActivate,false);assert.equal(f.uploads,1);
 assert.equal(f.db.prepare('SELECT reference FROM provider_source_bindings').get().reference,'office');assert.equal(f.db.prepare('SELECT local_revision FROM documents').get().local_revision,2);
 await prepareCutover(f.db,f.store,'drive',f.client,f.scope,f.entries);assert.equal(f.db.prepare('SELECT local_revision FROM documents').get().local_revision,2);
 const target=f.entries.find(e=>e.ID==='office');target.ModTime='2026-11-24T01:00:00Z';const attempts=new DeliveryAttempts(f.db),job=new JobQueue(f.db).claim(Date.now(),30000,'provider.deliver'),attempt=attempts.acquire(job);assert(attempt);attempts.markWriting(attempt);attempts.confirm(attempt,{fingerprint:rcloneFingerprint(target),digest:attempt.digest,size:attempt.size});
 assert.equal(cutoverReport(f.db,'drive',f.entries).canActivate,true);
});
test('both-side edits block preparation before any copy or local revision is changed',async t=>{
 const f=await fixture(t),id=await f.create();await new NativeMigration(f.db,f.store).migrate(id,f.client,f.scope,f.entries);f.original.ModTime='2026-11-24T00:00:00Z';f.entries.find(e=>e.ID==='office').ModTime='2026-11-24T00:00:00Z';
 await assert.rejects(prepareCutover(f.db,f.store,'drive',f.client,f.scope,f.entries),{code:'PROVIDER_CONFLICT'});assert.equal(f.uploads,1);assert.equal(f.db.prepare('SELECT local_revision FROM documents').get().local_revision,1);
});
test('script inventory skips spreadsheets without exporting or creating Office copies',async t=>{
 const f=await fixture(t,'xlsx');f.client.exportNative=()=>{throw Error('Excluded sheet must never be exported');};const report=await prepareCutover(f.db,f.store,'drive',f.client,f.scope,f.entries,['native']);assert.equal(report.items[0].status,'excluded');assert.equal(report.canActivate,true);assert.equal(f.uploads,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM documents').get().n,0);
});
test('a newer ingress confirmation cannot impersonate the refresh delivery receipt',async t=>{
 const f=await fixture(t),id=await f.create();await new NativeMigration(f.db,f.store).migrate(id,f.client,f.scope,f.entries);f.original.ModTime='2026-11-24T00:00:00Z';await prepareCutover(f.db,f.store,'drive',f.client,f.scope,f.entries);
 const target=f.entries.find(e=>e.ID==='office');target.ModTime='2026-11-24T02:00:00Z';target.Hashes.md5='b'.repeat(32);
 f.db.prepare('UPDATE provider_source_bindings SET fingerprint=?,confirmed_revision=2').run(rcloneFingerprint(target));f.db.prepare('UPDATE documents SET provider_revision=2').run();
 const report=cutoverReport(f.db,'drive',f.entries);assert.equal(report.items[0].status,'both_changed');assert.equal(report.canActivate,false);
});
test('a verified excluded spreadsheet may be moved out of scope without breaking activation planning',async t=>{
 const f=await fixture(t,'xlsx');await prepareCutover(f.db,f.store,'drive',f.client,f.scope,f.entries,['native']);f.entries.length=0;
 const report=cutoverReport(f.db,'drive',f.entries);assert.equal(report.items[0].originalId,'native');assert.equal(report.items[0].status,'excluded');assert.equal(report.canActivate,true);
});
