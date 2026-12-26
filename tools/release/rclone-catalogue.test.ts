import {asyncSqlite} from '../../apps/server/src/sqlite-async.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import {PostgresDatabase} from '../../apps/server/src/postgres/runtime.ts';
import type {Database} from '../../apps/server/src/database.ts';
import {publishRcloneCatalogue} from '../../apps/server/src/rclone/storage-worker.ts';
import {rcloneCatalogueProbe} from '../../apps/server/src/providers/credential-vault.ts';
import {rcloneFingerprint,type RcloneEntry} from '../../apps/server/src/rclone/client.ts';
const require=createRequire(new URL('../../apps/server/package.json',import.meta.url));
const Sqlite=require('better-sqlite3');

for(const dialect of ['sqlite','postgres'])test(dialect+' catalogue preserves cutovers and publishes or rolls back the complete scan',{
 skip:dialect==='postgres'&&!process.env.YOURWIKI_TEST_CATALOGUE_POSTGRES_URL,
},async ()=>{
 const raw=dialect==='postgres'?new PostgresDatabase(process.env.YOURWIKI_TEST_CATALOGUE_POSTGRES_URL!):asyncSqlite(new Sqlite(':memory:'));
 const db=raw as Database;
 try{
  // Temporary PostgreSQL tables keep the opt-in test independent of persistent product data.
  const temporary=dialect==='postgres'?'TEMPORARY ':'';
  (await db.exec(`CREATE ${temporary}TABLE rclone_drive_entries(connection_id text NOT NULL,reference text NOT NULL,path text NOT NULL,metadata text NOT NULL,seen_at bigint NOT NULL,PRIMARY KEY(connection_id,reference),UNIQUE(connection_id,path));
   CREATE ${temporary}TABLE rclone_drive_mounts(connection_id text PRIMARY KEY,scanned_at bigint);
   CREATE ${temporary}TABLE rclone_native_migrations(connection_id text,destination_reference text,committed_at bigint);
   CREATE ${temporary}TABLE provider_source_bindings(connection_id text,reference text,document_id text,fingerprint text);
   CREATE ${temporary}TABLE provider_sync_checks(document_id text PRIMARY KEY,due_at bigint)`));
  (await db.prepare('INSERT INTO rclone_drive_mounts VALUES(?,?)').run('drive',0));
  const entry=(id:string):RcloneEntry=>({ID:id,Path:id+'.md',Name:id+'.md',Size:12,MimeType:'text/markdown',IsDir:false,ModTime:'2026-12-11T00:00:00Z',Hashes:{md5:'a'.repeat(32)}});
  const keep=entry('native-copy'),stale=entry('stale'),same=entry('unchanged'),changed=entry('changed');
  (await publishRcloneCatalogue(db,'drive',[keep,stale]));
  (await db.prepare('INSERT INTO rclone_native_migrations VALUES(?,?,?)').run('drive',keep.ID,1));
  for(const item of [same,changed]){
   (await db.prepare('INSERT INTO provider_source_bindings VALUES(?,?,?,?)').run('drive',item.ID,item.ID,rcloneFingerprint(item)));
   (await db.prepare('INSERT INTO provider_sync_checks VALUES(?,?)').run(item.ID,60000));
  }
  const changedVersion={...changed,ModTime:'2026-12-11T01:00:00Z'};
  const incoming=[same,changedVersion,...Array.from({length:5000},(_,i)=>entry('file-'+i))];
  const started=performance.now();
  (await publishRcloneCatalogue(db,'drive',incoming));
  const elapsed=performance.now()-started;
  assert.equal((await db.prepare('SELECT count(*) n FROM rclone_drive_entries').get()).n,5003);
  assert.equal((await db.prepare('SELECT 1 FROM rclone_drive_entries WHERE reference=?').get(stale.ID)),undefined);
  assert.equal((await db.prepare('SELECT metadata FROM rclone_drive_entries WHERE reference=?').get(keep.ID)).metadata,JSON.stringify(keep));
  assert.equal((await db.prepare('SELECT due_at FROM provider_sync_checks WHERE document_id=?').get(same.ID)).due_at,60000);
  assert.equal((await db.prepare('SELECT due_at FROM provider_sync_checks WHERE document_id=?').get(changed.ID)).due_at,0);
  const prepare=db.prepare.bind(db);
  let writes=0;
  db.prepare=((sql:string)=>{
   const statement=prepare(sql),run=statement.run.bind(statement);
   statement.run=(async (...args:any[])=>{const result=(await run(...args));if(/^(?:INSERT INTO|UPDATE|DELETE FROM) rclone_drive_entries\b/i.test(sql))writes+=result.changes;return result;}) as typeof statement.run;
   return statement;
  }) as typeof db.prepare;
  // Repeated listings do not touch unchanged catalogue rows or their timestamps.
  const unchanged=(await db.prepare('SELECT * FROM rclone_drive_entries ORDER BY reference').all());
  (await db.prepare('UPDATE rclone_drive_mounts SET scanned_at=0 WHERE connection_id=?').run('drive'));
  (await publishRcloneCatalogue(db,'drive',incoming));
  assert.equal(writes,0);
  assert.deepEqual((await db.prepare('SELECT * FROM rclone_drive_entries ORDER BY reference').all()),unchanged);
  const scanTime=(await db.prepare('SELECT scanned_at FROM rclone_drive_mounts WHERE connection_id=?').get('drive')).scanned_at;
  assert(scanTime>0);
  assert.equal((await rcloneCatalogueProbe(db,'drive',same.ID))?.checkedAt,scanTime);
  assert.equal((await rcloneCatalogueProbe(db,'drive',keep.ID))?.checkedAt,0);
  const before=(await db.prepare('SELECT * FROM rclone_drive_entries ORDER BY reference').all());
  await assert.rejects(async ()=>(await publishRcloneCatalogue(db,'drive',[entry('a'),{...entry('b'),Path:'a.md'}])));
  assert.deepEqual((await db.prepare('SELECT * FROM rclone_drive_entries ORDER BY reference').all()),before);
  // Every moved path is vacated before publication: swaps, cycles, and reuse of a
  // deleted file's path all succeed, while another connection remains untouched.
  const a=entry('a'),b=entry('b'),c=entry('c'),d=entry('d');
  (await publishRcloneCatalogue(db,'other',[a]));
  (await publishRcloneCatalogue(db,'drive',[a,b,c,d]));
  writes=0;
  (await publishRcloneCatalogue(db,'drive',[{...a,Path:b.Path},{...b,Path:c.Path},{...c,Path:a.Path},{...entry('replacement'),Path:d.Path}]));
  assert.equal(writes,8); // Three moves and one deletion, followed by four inserts.
  assert.equal((await db.prepare('SELECT path FROM rclone_drive_entries WHERE connection_id=? AND reference=?').get('drive','a')).path,b.Path);
  assert.equal((await db.prepare('SELECT path FROM rclone_drive_entries WHERE connection_id=? AND reference=?').get('other','a')).path,a.Path);
  const next=[{...a,Path:c.Path},{...b,Path:b.Path},{...c,Path:a.Path},{...entry('replacement'),Path:d.Path}];
  (await publishRcloneCatalogue(db,'drive',next));
  assert.equal((await db.prepare('SELECT path FROM rclone_drive_entries WHERE connection_id=? AND reference=?').get('drive','a')).path,c.Path);
  // Metadata-only updates retain unaffected rows and refresh only the changed row.
  (await db.prepare('UPDATE rclone_drive_entries SET seen_at=1 WHERE connection_id=? AND reference<>?').run('drive',keep.ID));
  writes=0;
  (await publishRcloneCatalogue(db,'drive',next.map(e=>e.ID==='c'?{...e,Size:99}:e)));
  assert.equal(writes,1);
  assert.equal((await db.prepare('SELECT seen_at FROM rclone_drive_entries WHERE connection_id=? AND reference=?').get('drive','a')).seen_at,1);
  assert((await db.prepare('SELECT seen_at FROM rclone_drive_entries WHERE connection_id=? AND reference=?').get('drive','c')).seen_at>1);
  // Unchanged migrated destinations incur no writes; absent protected entries
  // lose scan freshness once and recover it when they actually reappear.
  (await publishRcloneCatalogue(db,'drive',[keep]));
  (await db.prepare('UPDATE rclone_drive_entries SET seen_at=1 WHERE connection_id=?').run('drive'));
  writes=0;
  (await publishRcloneCatalogue(db,'drive',[keep]));
  assert.equal(writes,0);
  assert((await rcloneCatalogueProbe(db,'drive',keep.ID))!.checkedAt>1);
  (await publishRcloneCatalogue(db,'drive',[]));
  assert.equal((await rcloneCatalogueProbe(db,'drive',keep.ID))!.checkedAt,0);
  writes=0;
  (await publishRcloneCatalogue(db,'drive',[]));
  assert.equal(writes,0);
  (await publishRcloneCatalogue(db,'drive',[keep]));
  assert.equal(writes,1);
  assert((await rcloneCatalogueProbe(db,'drive',keep.ID))!.checkedAt>1);
  // A stale native destination is omitted when a new ID now owns its path.
  (await publishRcloneCatalogue(db,'drive',[{...entry('new-id'),Path:keep.Path}]));
  assert.equal((await db.prepare('SELECT count(*) n FROM rclone_drive_entries WHERE connection_id=?').get('drive')).n,1);
  assert.equal((await db.prepare('SELECT reference FROM rclone_drive_entries WHERE connection_id=?').get('drive')).reference,'new-id');
  console.log(dialect+' atomic catalogue 5002 incoming entries: '+Math.round(elapsed)+'ms');
 }finally{raw.close();}
});

import {RcloneStorageWorker} from '../../apps/server/src/rclone/storage-worker.ts';
for(const dialect of ['sqlite','postgres'])test(dialect+' scheduler only trusts a matching, observed batch',{
 skip:dialect==='postgres'&&!process.env.YOURWIKI_TEST_CATALOGUE_POSTGRES_URL,
},async ()=>{
 const raw=dialect==='postgres'?new PostgresDatabase(process.env.YOURWIKI_TEST_CATALOGUE_POSTGRES_URL!):asyncSqlite(new Sqlite(':memory:'));
 const db=raw as Database;
 try{
  (await db.exec(`CREATE TEMPORARY TABLE provider_source_bindings(document_id text,connection_id text,reference text,fingerprint text,confirmed_revision bigint);
   CREATE TEMPORARY TABLE documents(id text,local_revision bigint,provider_revision bigint);
   CREATE TEMPORARY TABLE provider_connections(id text,enabled bigint,provider text);
   CREATE TEMPORARY TABLE rclone_drive_mounts(connection_id text,error_code text,scanned_at bigint);
   CREATE TEMPORARY TABLE rclone_drive_entries(connection_id text,reference text,metadata text,seen_at bigint);
   CREATE TEMPORARY TABLE provider_ingress_snapshots(document_id text);
   CREATE TEMPORARY TABLE provider_sync_actions(document_id text,state text);
   INSERT INTO provider_connections VALUES('drive',1,'google');
   INSERT INTO rclone_drive_mounts VALUES('drive',NULL,100000);
   INSERT INTO provider_ingress_snapshots VALUES('conflict');
   INSERT INTO provider_sync_actions VALUES('manual','queued');`));
  const ids=['same','stale','manual','conflict','changed','unconfirmed'];
  for(const id of ids){
   const entry={ID:id,Path:id,Name:id,IsDir:false,Size:17,ModTime:'2026-12-11T00:00:00Z',MimeType:'text/plain',Hashes:{md5:'a'.repeat(32)}};
   (await db.prepare('INSERT INTO documents VALUES(?,?,1)').run(id,id==='unconfirmed'?2:1));
   (await db.prepare("INSERT INTO provider_source_bindings VALUES(?,'drive',?,?,1)").run(id,id,rcloneFingerprint(entry)));
   (await db.prepare("INSERT INTO rclone_drive_entries VALUES('drive',?,?,?)").run(id,JSON.stringify({...entry,Size:id==='changed'?18:17}),id==='stale'?0:1));
  }
  assert.deepEqual([...(await RcloneStorageWorker.unchanged(db,ids,100001))],['same']);
  assert.equal((await RcloneStorageWorker.unchanged(db,ids,160001)).size,0);
 }finally{raw.close();}
});
