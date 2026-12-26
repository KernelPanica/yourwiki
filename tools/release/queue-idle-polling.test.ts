import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {openDatabase} from '../../apps/server/src/database.ts';
import {JobQueue} from '../../apps/server/src/jobs.ts';
import {IdlePoll} from '../../apps/server/src/idle-poll.ts';
import {ProviderLoop} from '../../apps/server/src/providers/provider-loop.ts';
import {PreviewWorker} from '../../apps/server/src/worker/preview-worker.ts';
import {GoogleDiscoveryWorker} from '../../apps/server/src/providers/google-discovery-worker.ts';
import {GoogleImportWorker} from '../../apps/server/src/providers/google-import-worker.ts';
import {GoogleTrashWorker} from '../../apps/server/src/providers/google-trash-worker.ts';
import {GoogleLifecycleWorker} from '../../apps/server/src/providers/google-lifecycle-worker.ts';
import {GoogleGrantsWorker} from '../../apps/server/src/providers/google-grant-sync.ts';
import {GoogleStorageWorker} from '../../apps/server/src/providers/google-storage-worker.ts';
import {GoogleStoragePush} from '../../apps/server/src/providers/google-storage-push.ts';
import {GoogleWatchWorker} from '../../apps/server/src/providers/google-watch.ts';
import {DeliveryWorker} from '../../apps/server/src/providers/delivery-worker.ts';
import {IngressWorker} from '../../apps/server/src/providers/ingress-worker.ts';
import {CredentialVault} from '../../apps/server/src/providers/credential-vault.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';
import type {BlobStore} from '../../apps/server/src/storage/blobs.ts';

test('idle backoff is bounded and work resets the next empty poll',()=>{
 const idle=new IdlePoll();assert.deepEqual(Array.from({length:8},()=>idle.next(true)),[250,500,1000,1000,1000,1000,1000,1000]);
 assert.equal(idle.next(false),0);assert.equal(idle.next(true),250);
});
test('empty and future-only claims plus dedupe reads need no write transaction',async t=>{
 const db=(await openDatabase(':memory:'));t.after(async ()=>(await db.close()));const queue=new JobQueue(db),key=randomUUID();
 const id=(await queue.enqueue({kind:'provider.pull',key,payload:{documentId:'one'}},5000));
 const transaction=db.transaction;db.transaction=(()=>{throw Error('unexpected writer reservation');}) as typeof db.transaction;
 assert.equal((await queue.claim(100,30000,'provider.pull')),null);
 assert.equal((await queue.hasPending(4999,'provider.pull')),false);assert.equal((await queue.hasPending(5000,'provider.pull')),true);
 assert.equal((await queue.enqueue({kind:'provider.pull',key,payload:{documentId:'one'}},5001)),id);
 await assert.rejects(async ()=>(await queue.enqueue({kind:'provider.pull',key,payload:{documentId:'changed'}},5001)),/Different payload/);
 db.transaction=transaction;
 // Even a future-dated exhausted row must be retired; an unexpired lease must not.
 (await db.prepare('UPDATE jobs SET attempts=max_attempts WHERE id=?').run(id));
 assert.equal((await queue.hasPending(100,'provider.pull')),true);assert.equal((await queue.claim(100,30000,'provider.pull')),null);
 assert.equal((await queue.status(id))?.state,'failed');
});
test('idle provider and preview workers reserve no writer lock after initial grant scan',async t=>{
 const db=(await openDatabase(':memory:'));t.after(async ()=>(await db.close()));
 const secrets={} as SecretConfigs,store={} as BlobStore;
 const vault=new CredentialVault(db,secrets),resolve=async()=>{throw Error('Unexpected provider IO');};
 const workers=[new PreviewWorker(db,store),new DeliveryWorker(db,store,vault,resolve),new IngressWorker(db,store,vault,resolve),new GoogleDiscoveryWorker(db,secrets),new GoogleImportWorker(db,store,secrets),new GoogleTrashWorker(db,secrets),new GoogleLifecycleWorker(db,secrets),new GoogleGrantsWorker(db,secrets),new GoogleStorageWorker(db,secrets),new GoogleWatchWorker(db,secrets,'https://wiki.example')];
 const {GoogleAuthPool}=await import('../../apps/server/src/providers/google-auth-pool.ts');const auth=new GoogleAuthPool(db,secrets);
 workers.push(new GoogleStoragePush(db,store,secrets,auth));
 t.after(async()=>{for(const worker of workers)if('close' in worker)await worker.close();await auth.close();await vault.close();});
 for(let turn=0;turn<2;turn++)for(const worker of workers)assert.equal(await worker.runOnce(),'idle');
 const transaction=db.transaction;db.transaction=(()=>{throw Error('unexpected writer reservation');}) as typeof db.transaction;
 try{for(let turn=0;turn<3;turn++)for(const worker of workers)assert.equal(await worker.runOnce(),'idle',worker.constructor.name);}finally{db.transaction=transaction;}
});
test('provider backoff preserves the 250ms catalogue scan cadence and aborts sleep',async t=>{
 const controller=new AbortController(),idle={async runOnce(){return 'idle';}},times:number[]=[];
 const loop=new ProviderLoop({async tick(){await Promise.resolve();times.push(performance.now());if(times.length===4)controller.abort();return {scanned:50};}},idle,idle);
 await loop.run(controller.signal);
 for(let n=1;n<times.length;n++)assert.ok(times[n]-times[n-1]<480,'catalogue scan unexpectedly backed off');
 const stop=new AbortController();let calls=0;
 const empty=new ProviderLoop({async tick(){calls++;return {scanned:0};}},idle,idle);
 const run=(empty.run(stop.signal));await new Promise(resolve=>setTimeout(resolve,30));stop.abort();await run;assert.equal(calls,1);
});

test('new preview work is published after idle preflight and leases remain fenced',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises');
 const {BlobStore}=await import('../../apps/server/src/storage/blobs.ts');
 const {DocumentService}=await import('../../apps/server/src/documents.ts');
 const directory=await mkdtemp('/tmp/wiki-queue-preview-'),store=await BlobStore.open(directory),db=(await openDatabase(':memory:'));
 t.after(async()=>{(await db.close());await rm(directory,{recursive:true,force:true});});
 const worker=new PreviewWorker(db,store);assert.equal(await worker.runOnce(),'idle');
 const user=randomUUID(),group=randomUUID();
 (await db.prepare("INSERT INTO users(id,username,display_name,password_hash) VALUES(?,?,?,'!')").run(user,user,'Queue fixture'));
 (await db.prepare('INSERT INTO groups(id,name) VALUES(?,?)').run(group,'Queue fixture'));
 (await db.prepare('INSERT INTO memberships(user_id,group_id) VALUES(?,?)').run(user,group));
 const source=await store.put((async function*(){yield Buffer.from('%PDF-1.7\nSynthetic queue fixture\n%%EOF');})(),{maxBytes:100});
 const created=(await new DocumentService(db,store).commitPreparedCreate({localOnly:true,userId:user,groupId:group,parentId:null,title:'Queue.pdf',format:'pdf'},source));
 assert.equal(await worker.runOnce(),'published');
 assert.equal(((await db.prepare('SELECT j.state FROM documents d JOIN jobs j ON j.id=d.preview_job_id WHERE d.id=?').get(created.documentId)) as {state:string}).state,'succeeded');
 const queue=new JobQueue(db),id=(await queue.enqueue({kind:'provider.pull',key:randomUUID(),payload:{}},100));
 const first=(await queue.claim(100,30,'provider.pull'))!;assert.equal(first.id,id);assert.equal((await queue.hasPending(129,'provider.pull')),false);assert.equal((await queue.hasPending(130,'provider.pull')),true);
 const second=(await queue.claim(130,30,'provider.pull'))!;assert.equal(second.reclaimed,true);assert.equal((await queue.complete(first,131)),false);assert.equal((await queue.complete(second,131)),true);
});
