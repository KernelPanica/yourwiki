import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase,type Database} from '../../apps/server/src/database.ts';
import {PostgresDatabase} from '../../apps/server/src/postgres/runtime.ts';
import {initializePostgresProductSchema,assertPostgresProductSchema,productSchemaMigrations} from '../../apps/server/src/postgres/product-schema.ts';
import {productSchemaVersion,productSchemaChecksum,productSourceChecksums} from '../../apps/server/src/postgres/product-schema.generated.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {JobQueue} from '../../apps/server/src/jobs.ts';
import {createSession,authenticateSession} from '../../apps/server/src/auth/sessions.ts';
import {DeliveryAttempts} from '../../apps/server/src/providers/delivery-attempts.ts';
import {SourceDelivery} from '../../apps/server/src/providers/delivery-status.ts';
import {ProviderSync} from '../../apps/server/src/providers/sync-status.ts';
import {SyncActions} from '../../apps/server/src/providers/sync-actions.ts';
import {ProviderOperationTimeline} from '../../apps/server/src/providers/provider-operation-timeline.ts';

const pgUrl=process.env.YOURWIKI_TIMELINE_POSTGRES_URL;
// Native v1 is the immutable projection through SQLite source migration 81.
const nativeV1SourceVersion=81;
async function fixture(t:TestContext,postgres=false,legacy=false,nativePrefix=1){
 const root=await mkdtemp(join(tmpdir(),'wiki-timeline-'));
 let db:Database,admin:PostgresDatabase|undefined,url:string|undefined,database:string|undefined;
 if(postgres){
  admin=new PostgresDatabase(pgUrl!);database='wiki_async_timeline_'+randomUUID().replaceAll('-','');(await admin.exec(`CREATE DATABASE ${database}`));
  const selected=new URL(pgUrl!);selected.pathname='/'+database;url=selected.href;
  const pg=new PostgresDatabase(url);
  if(legacy){
   (await pg.exec('CREATE TABLE yourwiki_product_state(id integer PRIMARY KEY CHECK(id=1),application_id bigint NOT NULL,schema_version integer NOT NULL,schema_checksum text NOT NULL); CREATE TABLE yourwiki_product_migrations(version integer PRIMARY KEY,checksum text NOT NULL); CREATE TABLE schema_migrations(version integer PRIMARY KEY,checksum text NOT NULL);'));
   for(const entry of productSchemaMigrations.slice(0,nativePrefix)){
    (await pg.exec(entry.sql));
    (await pg.prepare('INSERT INTO yourwiki_product_migrations(version,checksum) VALUES(?,?)').run(entry.version,entry.checksum));
   }
   const sourceVersion=nativePrefix===1?nativeV1SourceVersion:83;
   for(const [index,checksum] of productSourceChecksums.slice(0,sourceVersion).entries())(await pg.prepare('INSERT INTO schema_migrations(version,checksum) VALUES(?,?)').run(index+1,checksum));
   (await pg.prepare('INSERT INTO yourwiki_product_state VALUES(1,?,?,?)').run(0x5957494b,sourceVersion,nativePrefix===1?productSchemaMigrations[0].checksum:productSchemaChecksum));
  }else (await initializePostgresProductSchema(pg));
  db=pg as unknown as Database;
 }else db=(await openDatabase(join(root,'workspace.sqlite3')));
 t.after(async()=>{(await db.close());if(admin){(await admin.exec(`DROP DATABASE ${database}`));(await admin.close());}await rm(root,{recursive:true,force:true});});
 const now=Date.now(),id='doc',store=await BlobStore.open(join(root,'store'));
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash) VALUES('u','u','U','!');INSERT INTO groups(id,name) VALUES('g','G');INSERT INTO memberships VALUES('u','g');INSERT INTO resources(id,kind,owner_id,group_id) VALUES('doc','document','u','g');"));
 (await db.prepare("INSERT INTO documents(id,title,format,local_revision,published_revision,provider_revision,created_at) VALUES(?,'Doc','txt',2,1,1,?)").run(id,now));
 for(const revision of [1,2])(await db.prepare('INSERT INTO document_versions(document_id,revision,digest,size,author_id,created_at) VALUES(?,?,?,1,?,?)').run(id,revision,'a'.repeat(64),'u',now));
 (await db.prepare("INSERT INTO provider_connections(id,provider,label,encrypted_config,enabled,created_at,updated_at) VALUES('drive','google','Drive','opaque',1,?,?)").run(now,now));
 (await db.prepare("INSERT INTO provider_source_bindings(document_id,connection_id,reference,fingerprint,confirmed_revision,created_at) VALUES(?,'drive','remote','baseline',1,?)").run(id,now));
 const queue=new JobQueue(db),timeline=new ProviderOperationTimeline(db);
 return {db,store,id,queue,timeline,url,postgres};
}

test('PostgreSQL: native operation timeline history keeps its installed checksums',()=>{
 assert.deepEqual(productSchemaMigrations.slice(0,3).map(entry=>entry.checksum),[
  '21f377a22c6ced290bab75b64db8a62b702be432e5e269125a38183b8a64c2eb',
  '017c0b7c34398ba96ef7e1ac6573c8567d4485712b9164df9e3d3040e781f822',
  'f9c9f4cee94489dfb3752756e3864569cbb3c4c70ddd86483405edd7489bd7aa',
 ]);
});

test('PostgreSQL: native v3 upgrades without changing existing timeline history',{skip:!pgUrl},async t=>{
 const f=await fixture(t,true,true,3);
 const ledger=(await f.db.prepare('SELECT * FROM yourwiki_product_migrations ORDER BY version').all());
 const events=(await f.db.prepare('SELECT * FROM provider_operation_events ORDER BY id').all());
 (await assertPostgresProductSchema(f.db,true));
 await assert.rejects(async ()=>(await assertPostgresProductSchema(f.db)),/explicit migration/);
 (await initializePostgresProductSchema(f.db));
 assert.deepEqual((await f.db.prepare('SELECT * FROM yourwiki_product_migrations WHERE version<=3 ORDER BY version').all()),ledger);
 assert.deepEqual((await f.db.prepare('SELECT * FROM provider_operation_events ORDER BY id').all()),events);
 (await assertPostgresProductSchema(f.db));
 (await initializePostgresProductSchema(f.db));
 assert.equal((await f.timeline.snapshot(f.id)).statuses.delivery.state,'pending');
 (await f.db.prepare('UPDATE provider_connections SET enabled=0 WHERE id=?').run('drive'));
 assert.equal((await f.timeline.snapshot(f.id)).statuses.delivery.state,'blocked');
});

test('PostgreSQL: scoped values preserve statuses and visit one document in a large workspace',{skip:!pgUrl},async t=>{
 const f=await fixture(t,true),d=(await delivery(f));
 (await d.attempts.markWriting(d.attempt));
 (await f.db.transaction(async ()=>{
  (await f.db.exec(`ALTER TABLE documents DISABLE TRIGGER USER;
INSERT INTO resources(id,kind,owner_id,group_id) SELECT 'noise-'||n,'document','u','g' FROM generate_series(1,5000) n;
INSERT INTO documents(id,title,format,created_at) SELECT 'noise-'||n,'Noise','txt',1 FROM generate_series(1,5000) n;
ALTER TABLE documents ENABLE TRIGGER USER;
ANALYZE documents;`));
 })());
 (await f.db.transaction(async ()=>{
  (await f.db.prepare("SELECT set_config('yourwiki.operation_time',?,true)").get(String(Date.now())));
  const expected=(await f.db.prepare("SELECT * FROM provider_operation_values WHERE document_id='doc' ORDER BY kind").all());
  assert.deepEqual((await f.db.prepare("SELECT * FROM provider_operation_values_for(ARRAY['doc','doc','missing']::text[]) ORDER BY kind").all()),expected);
  assert.deepEqual((await f.db.prepare('SELECT * FROM provider_operation_values_for(ARRAY[]::text[])').all()),[]);
  assert.deepEqual((await f.db.prepare('SELECT * FROM provider_operation_values_for(NULL::text[])').all()),[]);
 })());
 const source=((await f.db.prepare("SELECT prosrc FROM pg_proc WHERE oid='provider_operation_values_for(text[])'::regprocedure").get()) as any).prosrc;
 const explain=(await f.db.prepare('EXPLAIN (ANALYZE,FORMAT JSON) '+source.replace('ANY(ids)',"ANY(ARRAY['doc']::text[])")).get()) as any;
 const plan=explain['QUERY PLAN'][0].Plan;
 const scans:any[]=[];
 function visit(node:any){if(node['Relation Name']==='documents')scans.push(node);for(const child of node.Plans??[])visit(child);}
 visit(plan);
 assert.ok(scans.length>0);
 assert.ok(scans.every(scan=>scan['Actual Rows']===1&&scan['Actual Loops']===1&&scan['Node Type'].includes('Index')),JSON.stringify(scans));
 (await f.db.prepare('INSERT INTO resource_tombstones(resource_id,purged_at,purged_by) VALUES(?,?,?)').run(f.id,Date.now(),'u'));
 assert.deepEqual((await f.db.prepare("SELECT * FROM provider_operation_values_for(ARRAY['doc']::text[])").all()),[]);
});
async function delivery(f:Awaited<ReturnType<typeof fixture>>){
 const now=Date.now();
 const jobId=(await f.queue.enqueue({kind:'provider.deliver',key:randomUUID(),payload:{documentId:f.id,requestedRevision:2}},now));
 (await f.db.prepare('INSERT INTO provider_delivery_requests(document_id,requested_revision,updated_at,delivery_job_id) VALUES(?,2,?,?)').run(f.id,now,jobId));
 const job=(await f.queue.claim(now,30000,'provider.deliver'))!;
 const attempts=new DeliveryAttempts(f.db),attempt=(await attempts.acquire(job,now))!;
 return {job,attempts,attempt};
}
for(const postgres of [false,true]){
 const label=postgres?'PostgreSQL':'SQLite',options={skip:postgres&&!pgUrl};
 test(`${label}: workers durably capture rapid delivery/action states without any subscriber`,options,async t=>{
  const f=await fixture(t,postgres),start=(await f.timeline.snapshot(f.id)),d=(await delivery(f));
  (await d.attempts.markWriting(d.attempt));
  const heartbeat=(await f.timeline.snapshot(f.id)).cursor;
  (await d.attempts.renew(d.attempt));
  assert.equal((await f.timeline.snapshot(f.id)).cursor,heartbeat,'A live heartbeat is not a panel transition');
  (await d.attempts.recordOutcome(d.attempt,'unknown','PROVIDER_UNKNOWN'));
  (await d.attempts.recordOutcome(d.attempt,'retryable','PROVIDER_UNAVAILABLE'));
  const session=(await createSession(f.db,'u')),actor=(await authenticateSession(f.db,session.token))!;
  const actions=new SyncActions(f.db,f.store);
  const ticket=(await actions.request(actor,f.id,'check',{requestId:randomUUID(),baseLocalRevision:2,snapshotId:null}));
  const job=(await f.queue.claim(Date.now(),30000,'provider.pull'))!;(await actions.finish(job,'CONFLICT'));
  const page=(await f.timeline.page(f.id,start.cursor));
  const states=page.items.filter(e=>e.kind==='delivery').map(e=>(e.status as any).state);
  assert.deepEqual(states,['pending','sending','unknown','retryable']);
  assert.deepEqual(page.items.filter(e=>e.kind==='action').map(e=>(e.status as any).state),['queued','refused']);
  const baseline=(await f.timeline.snapshot(f.id));
  assert.deepEqual(baseline.statuses.delivery,(await new SourceDelivery(f.db,f.store).status('u',f.id)));
  assert.deepEqual(baseline.statuses.sync,(await new ProviderSync(f.db,f.store).status('u',f.id)));
  assert.deepEqual(baseline.statuses.action,(await actions.status('u',f.id,ticket.requestId)));
  assert.equal(new Set(page.items.map(e=>e.cursor)).size,page.items.length);
  for(let i=1;i<page.items.length;i++)assert.ok(BigInt(page.items[i].cursor)>BigInt(page.items[i-1].cursor));
  const paged:any[]=[];let after=start.cursor,more=true;
  while(more){const next=(await f.timeline.page(f.id,after,1));paged.push(...next.items);after=next.nextCursor;more=next.hasMore;}
  assert.deepEqual(paged,page.items);
 });
 test(`${label}: equal persisted server times retain distinct committed event cursors`,options,async t=>{
  const f=await fixture(t,postgres),before=(await f.timeline.snapshot(f.id)),time=Date.now();
  const insert=f.db.prepare('INSERT INTO provider_operation_events(document_id,kind,server_time,status) VALUES(?,?,?,?)');
  for(const state of ['pending','sending','unknown'])(await insert.run(f.id,'delivery',time,JSON.stringify({...before.statuses.delivery,state})));
  const first=(await f.timeline.page(f.id,before.cursor,1)),second=(await f.timeline.page(f.id,first.nextCursor,1)),third=(await f.timeline.page(f.id,second.nextCursor,1));
  assert.deepEqual([first,second,third].map(page=>(page.items[0]!.status as any).state),['pending','sending','unknown']);
  assert.ok([first,second,third].every(page=>page.items[0]!.serverTime===time));
  assert.equal(new Set([first,second,third].map(page=>page.items[0]!.cursor)).size,3);
 });
 test(`${label}: lease-only interruption is replayed at its deadline before a later worker write`,options,async t=>{
  const f=await fixture(t,postgres),now=Date.now();
  const jobId=(await f.queue.enqueue({kind:'provider.pull',key:randomUUID(),payload:{documentId:f.id},maxAttempts:1},now));
  (await f.db.prepare('INSERT INTO provider_sync_checks(document_id,sequence,due_at,job_id) VALUES(?,1,?,?)').run(f.id,now+30000,jobId));
  const job=(await f.queue.claim(Date.now(),100,'provider.pull'))!;
  const before=(await f.timeline.snapshot(f.id));assert.equal(before.statuses.sync.state,'checking');
  const deadline=((await f.db.prepare('SELECT lease_until FROM jobs WHERE id=?').get(job.id)) as {lease_until:number}).lease_until;
  await delay(Math.max(0,deadline-Date.now())+30);
  // No timeline reader or scheduler existed during the wait. Recovery writes must not erase the expiry.
  (await f.queue.claim(Date.now(),100,'provider.pull'));
  const events=(await f.timeline.page(f.id,before.cursor)).items.filter(e=>e.kind==='sync');
  assert.deepEqual(events.map(e=>(e.status as any).state),['interrupted','failed']);
  assert.equal(events[0]!.serverTime,deadline);
  assert.equal((events[0]!.status as any).errorCode,'INGRESS_INTERRUPTED');
  assert.deepEqual((await f.timeline.snapshot(f.id)).statuses.sync,(await new ProviderSync(f.db,f.store).status('u',f.id)));
 });
 test(`${label}: one real multi-row confirm commit publishes only its final panel status`,options,async t=>{
  const f=await fixture(t,postgres),d=(await delivery(f));
  (await d.attempts.markWriting(d.attempt));
  const before=(await f.timeline.snapshot(f.id));
  assert.equal(before.statuses.delivery.state,'sending');
  (await d.attempts.confirm(d.attempt,{fingerprint:'confirmed-receipt',digest:'a'.repeat(64),size:1}));
  const events=(await f.timeline.page(f.id,before.cursor)).items.filter(event=>event.kind==='delivery');
  assert.deepEqual(events.map(event=>(event.status as any).state),['confirmed'],'Attempt/binding/document update order cannot invent a pending or failed state');
  assert.deepEqual((await f.timeline.snapshot(f.id)).statuses.delivery,(await new SourceDelivery(f.db,f.store).status('u',f.id)));
 });
 test(`${label}: rolled-back writes leave no timeline rows and completed purge erases journal metadata`,options,async t=>{
  const f=await fixture(t,postgres),before=(await f.timeline.snapshot(f.id));
  await assert.rejects(async ()=>(await f.db.transaction(async ()=>{(await f.db.prepare('UPDATE documents SET local_revision=local_revision+1 WHERE id=?').run(f.id));throw Error('rollback');})()));
  assert.equal((await f.timeline.snapshot(f.id)).cursor,before.cursor);
  await assert.rejects(async ()=>(await f.db.prepare('UPDATE provider_operation_events SET server_time=0 WHERE document_id=?').run(f.id)),postgres?((error:unknown)=>error instanceof Error&&'code' in error&&error.code==='P0001'):/append-only/);
  (await f.db.prepare('INSERT INTO resource_tombstones(resource_id,purged_at,purged_by) VALUES(?,?,?)').run(f.id,Date.now(),'u'));
  (await f.db.prepare('INSERT INTO resource_purge_cleanup(resource_id) VALUES(?)').run(f.id));
  (await f.db.prepare("UPDATE resource_purge_cleanup SET state='complete' WHERE resource_id=?").run(f.id));
  assert.equal(((await f.db.prepare('SELECT count(*) AS n FROM provider_operation_events WHERE document_id=?').get(f.id)) as any).n,0);
  (await f.db.prepare('UPDATE documents SET title=title WHERE id=?').run(f.id));
  assert.equal(((await f.db.prepare('SELECT count(*) AS n FROM provider_operation_events WHERE document_id=?').get(f.id)) as any).n,0,'A purged resource never acquires new timeline history');
  (await f.db.exec("INSERT INTO resources(id,kind,owner_id,group_id) VALUES('gone','document','u','g'); INSERT INTO documents(id,title,format,created_at) VALUES('gone','Gone','txt',1)"));
  assert.ok(((await f.db.prepare("SELECT count(*) AS n FROM provider_operation_events WHERE document_id='gone'").get()) as any).n>0);
  (await f.db.exec("DELETE FROM documents WHERE id='gone'"));
  assert.equal(((await f.db.prepare("SELECT count(*) AS n FROM provider_operation_events WHERE document_id='gone'").get()) as any).n,0,'Physical deletion cascades journal metadata');
 });
}

test('PostgreSQL: native v1 upgrades transactionally without rewriting its historical checksum',{skip:!pgUrl},async t=>{
 const f=await fixture(t,true,true),before=(await f.db.prepare('SELECT checksum FROM yourwiki_product_migrations WHERE version=1').get());
 (await initializePostgresProductSchema(f.db as unknown as PostgresDatabase));
 assert.deepEqual((await f.db.prepare('SELECT checksum FROM yourwiki_product_migrations WHERE version=1').get()),before);
 assert.equal(((await f.db.prepare('SELECT count(*) AS n FROM yourwiki_product_migrations').get()) as any).n,productSchemaMigrations.length);
 assert.equal(((await f.db.prepare('SELECT schema_version FROM yourwiki_product_state WHERE id=1').get()) as any).schema_version,productSchemaVersion);
 assert.equal(((await f.db.prepare('SELECT count(*) AS n FROM schema_migrations').get()) as any).n,productSourceChecksums.length);
 (await initializePostgresProductSchema(f.db as unknown as PostgresDatabase));
 assert.equal(((await f.db.prepare('SELECT count(*) AS n FROM yourwiki_product_migrations').get()) as any).n,productSchemaMigrations.length);
 assert.equal((await f.timeline.snapshot(f.id)).statuses.delivery.state,'pending');
});

test('PostgreSQL: different-table writers and catchup serialize before exposing per-document cursors',{skip:!pgUrl},async t=>{
 const f=await fixture(t,true),seed=(await f.timeline.snapshot(f.id));
 const {Client}=createRequire(new URL('../postgres/package.json',import.meta.url))('pg');
 const first=new Client({connectionString:f.url}),second=new Client({connectionString:f.url}),reader=new Client({connectionString:f.url});
 await Promise.all([first.connect(),second.connect(),reader.connect()]);
 try{
  const secondPid=(await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  const readerPid=(await reader.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  await first.query('BEGIN');await first.query("UPDATE documents SET local_revision=local_revision+1 WHERE id='doc'");
  // The first transaction changed a panel and holds its fence; journal IDs publish at commit.
  await second.query('BEGIN');
  const writing=second.query("UPDATE provider_connections SET enabled=0,revision=revision+1 WHERE id='drive'").then(()=>second.query('COMMIT'));
  const reading=((((async()=>{await reader.query('BEGIN');await reader.query("SELECT provider_operation_capture(ARRAY['doc']::text[])");const result=await reader.query("SELECT id::text AS cursor FROM provider_operation_events WHERE document_id='doc' AND id>$1::bigint ORDER BY id",[seed.cursor]);const cursor=(await reader.query("SELECT MAX(id)::text AS cursor FROM provider_operation_events WHERE document_id='doc'")).rows[0].cursor;await reader.query('COMMIT');return {items:result.rows,cursor};})())));
  await delay(50);
  const waits=(await f.db.prepare('SELECT pid,wait_event FROM pg_stat_activity WHERE pid IN (?,?)').all(secondPid,readerPid)) as {pid:number;wait_event:string}[];
  assert.equal(waits.length,2);assert.ok(waits.every(row=>row.wait_event==='advisory'),JSON.stringify(waits));
  await first.query('COMMIT');
  const [,caught]=await Promise.all([writing,reading]);
  const following=(await f.timeline.page(f.id,caught.cursor)).items;
  const all=(await f.timeline.page(f.id,seed.cursor)).items;
  assert.deepEqual([...caught.items.map((row:any)=>row.cursor),...following.map(row=>row.cursor)],all.map(row=>row.cursor),'Catchup cannot skip uncommitted lower rows or duplicate a later transition');
 }finally{await first.query('ROLLBACK').catch(()=>undefined);await second.query('ROLLBACK').catch(()=>undefined);await reader.query('ROLLBACK').catch(()=>undefined);await Promise.all([first.end(),second.end(),reader.end()]);}
});
