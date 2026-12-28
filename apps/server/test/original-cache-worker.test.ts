import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase} from '../src/database.ts';
import {DocumentService} from '../src/documents.ts';
import {bindExistingSource} from '../src/providers/source-bindings.ts';
import {BlobStore} from '../src/storage/blobs.ts';
import {RcloneOriginalStore} from '../src/storage/rclone-originals.ts';
import {OriginalCacheWorker} from '../src/storage/original-cache-worker.ts';

(test('original cache reports safe failure reasons while retaining unverified local bytes',async t=>{
 for(const [error,code] of [
  [new Error('PROVIDER_SOURCE_CHANGED'),'PROVIDER_SOURCE_CHANGED'],
  [new Error('CORRUPT_LOCAL_COPY'),'CORRUPT_LOCAL_COPY'],
  [Object.assign(new Error('private filesystem path'),{code:'EACCES'}),'EACCES'],
  [Object.assign(new Error('secret remote configuration'),{code:'PRIVATE_TOKEN'}),'VERIFICATION_FAILED'],
 ] as const)await t.test(code,async t=>{
  const root=await mkdtemp(join(tmpdir(),'wiki-original-cache-'));t.after(async ()=>(await rm(root,{recursive:true,force:true})));
  const database=join(root,'database.sqlite3'),db=(await openDatabase(database));t.after(async ()=>(await db.close()));
  (await db.exec("INSERT INTO users(id,username,display_name,password_hash) VALUES('u','u','U','!'); INSERT INTO groups(id,name) VALUES('g','G'); INSERT INTO memberships VALUES('u','g'); INSERT INTO provider_connections(id,provider,label,encrypted_config,enabled,created_at,updated_at) VALUES('live','google','Live','a',1,1,1);"));
  const storage=join(root,'storage'),local=await BlobStore.open(storage),bytes=Buffer.from('pending verification');
  const ref=await local.put((async function*(){yield bytes;})(),{maxBytes:100});
  const doc=(await new DocumentService(db,local).commitPreparedCreate({userId:'u',title:'original',format:'pdf',groupId:'g',parentId:null,localOnly:true},ref));
  (await bindExistingSource(db,{documentId:doc.documentId,connectionId:'live',reference:'remote',fingerprint:JSON.stringify(['rclone-drive-v1']),confirmedRevision:1,confirmedDigest:ref.digest,confirmedSize:ref.size,now:1}));
  (await db.prepare('INSERT INTO rclone_drive_mounts(connection_id,binary_path,config_path,mount_path,staging_path) VALUES(?,?,?,?,?)').run('live','/tmp/rclone','/tmp/conf','/tmp/mount','/tmp/stage'));
  (await db.prepare('INSERT INTO rclone_drive_entries VALUES(?,?,?,?,?)').run('live','remote','original.pdf','{}',1));
  const store=new RcloneOriginalStore(storage,local,async()=>{throw error;});
  const logs:string[]=[];t.mock.method(console,'info',(value:string)=>logs.push(value));
  (await db.exec('UPDATE rclone_drive_entries SET seen_at=0'));
  assert.equal(await new OriginalCacheWorker(database,storage,store).runOnce(),'idle');
  assert.deepEqual(logs,[]);assert.equal(await local.verify(ref),true);
  (await db.exec('UPDATE rclone_drive_entries SET seen_at=1'));
  const worker=new OriginalCacheWorker(database,storage,store);
  assert.equal(await worker.runOnce(),'idle');
  assert.deepEqual(logs.map(line=>JSON.parse(line)),[{originalCache:{removed:0,bytes:0,failed:1,errors:{[code]:1}}}]);
  assert.equal(await local.verify(ref),true);
  assert.equal(await worker.runOnce(),'idle');assert.equal(logs.length,1);
 });
}));
