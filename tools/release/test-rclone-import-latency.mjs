import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {RcloneDriveAdapter} from '../../apps/server/src/rclone/adapter.ts';
import {pendingRcloneImports,rcloneImportRetryMs} from '../../apps/server/src/rclone/storage-worker.ts';

const entry={ID:'doc',Path:'New.docx',Name:'New.docx',Size:3,IsDir:false,
 MimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
 ModTime:'2026-11-30T00:00:00Z',Hashes:{md5:createHash('md5').update('new').digest('hex')}};
const scope={check(){}};
async function fixture(t,after=entry){
 const mount=await mkdtemp(join(tmpdir(),'wiki-import-latency-'));
 t.after(async ()=>(await rm(mount,{recursive:true,force:true})));
 await writeFile(join(mount,entry.Path),'new');
 const requests=[];
 const client={check(){},async refresh(){requests.push('refresh');},async stat(){requests.push('stat');return after;}};
 const reader=new RcloneDriveAdapter({runtime:{mount},reference:entry.ID,path:entry.Path,check(){}},client);
 return {reader,requests};
}
async function collect(bytes){const chunks=[];for await(const chunk of bytes)chunks.push(chunk);return Buffer.concat(chunks).toString();}

test('first binary import reuses the catalogue observation and checks the final remote fingerprint',async t=>{
 const {reader,requests}=await fixture(t);
 assert.equal(await collect((await reader.readFromCatalogue(entry,scope)).bytes),'new');
 assert.deepEqual(requests,['refresh','stat']);
 requests.length=0;
 assert.equal(await collect((await reader.read(entry.ID,scope)).bytes),'new');
 assert.deepEqual(requests,['stat','refresh','stat']);
});
test('a concurrent remote change still rejects the staged import',async t=>{
 const {reader,requests}=await fixture(t,{...entry,ModTime:'2026-12-01T00:00:00Z'});
 await assert.rejects(collect((await reader.readFromCatalogue(entry,scope)).bytes),{code:'PROVIDER_CONFLICT'});
 assert.deepEqual(requests,['refresh','stat']);
});
test('transient discovery failures become eligible before the 30-second target',()=>{
 for(const code of ['PROVIDER_UNAVAILABLE','PROVIDER_CONFLICT','PROVIDER_SOURCE_CHANGED','ENOENT']){
  const deadline=rcloneImportRetryMs(code);
  assert.equal(deadline,5000);
  assert.equal(pendingRcloneImports([entry],()=>false,new Map([[entry.ID,deadline]]),deadline-1).length,0);
  assert.deepEqual(pendingRcloneImports([entry],()=>false,new Map([[entry.ID,deadline]]),deadline),[entry]);
 }
 assert.equal(rcloneImportRetryMs('IMPORT_FAILED'),60000);
});
