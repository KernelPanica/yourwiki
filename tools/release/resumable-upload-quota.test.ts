import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../../apps/server/src/database.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {ResumableUploads,UploadError} from '../../apps/server/src/uploads.ts';

async function* bytes(value:string){yield Buffer.from(value);}
const quota=(error:unknown)=>error instanceof UploadError&&error.code==='UPLOAD_QUOTA_EXCEEDED';

test('resumable uploads charge accepted bytes without letting one owner monopolize pending capacity',async t=>{
  const root=await mkdtemp(join(tmpdir(),'wiki-upload-quota-')),db=(await openDatabase(':memory:')),store=await BlobStore.open(root);
  t.after(async()=>{(await db.close());await rm(root,{recursive:true,force:true});});
  (await db.exec("INSERT INTO users(id,username,display_name,password_hash) VALUES('attacker','attacker','Attacker','!'),('other','other','Other','!'),('third','third','Third','!');INSERT INTO groups(id,name) VALUES('g','Group');INSERT INTO memberships VALUES('attacker','g'),('other','g'),('third','g')"));
  const uploads=new ResumableUploads(db,store,{maxFileBytes:8,maxPendingBytes:16,maxOwnerPendingBytes:8,chunkBytes:4});
  const create=async (user:string,title:string)=>(await uploads.create(user,{mode:'create',size:8,title,format:'md',parentId:null,groupId:'g'}));
  const first=(await create('attacker','First')),second=(await create('attacker','Second')),other=(await create('other','Other')),third=(await create('third','Third'));

  assert.deepEqual((await db.prepare('SELECT COALESCE(SUM(offset),0) AS bytes,COUNT(*) AS records FROM uploads').get()),{bytes:0,records:4});
  await uploads.append('attacker',first.id,0,bytes('aaaa'));
  await uploads.append('attacker',first.id,4,bytes('bbbb'));
  await assert.rejects(uploads.append('attacker',second.id,0,bytes('cccc')),quota);
  await uploads.append('other',other.id,0,bytes('dddd'));
  await uploads.append('other',other.id,4,bytes('eeee'));
  await assert.rejects(uploads.append('third',third.id,0,bytes('ffff')),quota);

  const completed=await uploads.finish('attacker',first.id);
  assert.equal(completed.revision,1);
  assert.equal((await uploads.status('attacker',first.id)).state,'completed');
  await uploads.cleanupExpired();
  assert.equal((await uploads.append('third',third.id,0,bytes('gggg'))).offset,4);
});
