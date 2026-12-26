import {test} from 'node:test';import assert from 'node:assert/strict';import {openDatabase} from '../../apps/server/src/database.ts';import {GoogleGrantPlanner} from '../../apps/server/src/providers/google-grant-sync.ts';import {PreviewWorker} from '../../apps/server/src/worker/preview-worker.ts';
test('ACL scanning releases its batch budget and resumes from the last planned object',async t=>{
 const db=(await openDatabase(':memory:'));t.after(async ()=>(await db.close()));(await db.exec("INSERT INTO users(id,username,display_name,password_hash) VALUES('u','u','User','!');INSERT INTO groups(id,name) VALUES('g','Group');INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at) VALUES('drive','google','Drive','cipher',1,1);"));
 for(const id of ['a','b','c']){(await db.prepare("INSERT INTO resources(id,kind,owner_id,group_id) VALUES(?,'document','u','g')").run(id));(await db.prepare("INSERT INTO documents(id,title,format,created_at) VALUES(?,?,'docx',1)").run(id,id));(await db.prepare("INSERT INTO document_versions(document_id,revision,digest,size,author_id,created_at) VALUES(?,1,?,1,'u',1)").run(id,'a'.repeat(64)));(await db.prepare("INSERT INTO provider_source_bindings(document_id,connection_id,reference,fingerprint,confirmed_revision,created_at) VALUES(?,'drive',?,'verified',1,1)").run(id,id));}
 let time=0;const seen=[],planner=new GoogleGrantPlanner(db,{planningClock:()=>time});planner.plan=id=>{seen.push(id);time+=101;};
 assert.equal((await planner.tick()),1);assert.equal((await db.prepare('SELECT cursor FROM provider_google_acl_scan').get()).cursor,'a');assert.equal((await planner.tick()),1);assert.equal((await planner.tick()),1);assert.deepEqual(seen,['a','b','c']);assert.equal((await planner.tick()),0);
});
test('a busy DB before preview claim retries without restarting the worker',async t=>{
 const db=(await openDatabase(':memory:'));t.after(async ()=>(await db.close()));const worker=new PreviewWorker(db,{}),controller=new AbortController();let calls=0;
 worker.runOnce=async()=>{if(++calls===1)throw Object.assign(new Error('busy'),{code:'SQLITE_BUSY'});controller.abort();return 'idle';};await worker.run(controller.signal);assert.equal(calls,2);
});
test('preview retry does not hide unrelated programming failures',async t=>{const db=(await openDatabase(':memory:'));t.after(async ()=>(await db.close()));const worker=new PreviewWorker(db,{});worker.runOnce=async()=>{throw new Error('fatal');};await assert.rejects(worker.run(new AbortController().signal),/fatal/);});
import {ProviderLoop} from '../../apps/server/src/providers/provider-loop.ts';
test('a continuously busy provider loop yields to timers between jobs',async t=>{
 const controller=new AbortController();let calls=0,timerFired=false;const timer=setTimeout(()=>{timerFired=true;},0);t.after(()=>clearTimeout(timer));
 const available={async runOnce(){if(++calls===5)controller.abort();return 'worked';}},loop=new ProviderLoop({tick(){}},available,available);
 await loop.run(controller.signal);assert.equal(calls,5);assert.equal(timerFired,true);
});
