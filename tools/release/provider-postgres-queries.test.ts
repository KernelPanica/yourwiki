import {asyncSqlite} from '../../apps/server/src/sqlite-async.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {PostgresDatabase} from '../../apps/server/src/postgres/runtime.ts';
import type {Database} from '../../apps/server/src/database.ts';
import {GoogleGrantPlanner} from '../../apps/server/src/providers/google-grant-sync.ts';
import {OfficeOpenings} from '../../apps/server/src/office/openings.ts';
const require=createRequire(new URL('../../apps/server/package.json',import.meta.url));
const Sqlite=require('better-sqlite3');
for(const dialect of ['sqlite','postgres'])test(dialect+' provider SQL preserves unknown grants and reaps only unused expired Office handoffs',{
 skip:dialect==='postgres'&&!process.env.YOURWIKI_TEST_PROVIDER_POSTGRES_URL,
},async ()=>{
 const raw=dialect==='postgres'?new PostgresDatabase(process.env.YOURWIKI_TEST_PROVIDER_POSTGRES_URL!):asyncSqlite(new Sqlite(':memory:'));
 const db=raw as Database;
 try{
  const temporary=dialect==='postgres'?'TEMPORARY ':'';
  for(const sql of [
   'provider_source_bindings(document_id text,connection_id text,reference text)',
   'provider_connections(id text,revision bigint,provider text,enabled bigint)',
   'provider_google_identities(user_id text,email text,active bigint)',
   'provider_google_grant_imports(reference text,recipient text)',
   'provider_google_grants(reference text,recipient text)',
   'app_state(id bigint,export_disabled bigint)',
   'resources(id text,parent_id text,export_disabled bigint,trashed bigint)',
   "provider_google_export_rules(reference text PRIMARY KEY,connection_id text,connection_revision bigint,desired bigint,state text DEFAULT 'pending')",
   'users(id text,active bigint,auth_version bigint)',
   'sessions(token_hash text,expires_at bigint,user_id text,auth_version bigint)',
   'office_openings(browser_session_hash text,open_id text,state text,created_at bigint,claimed_at bigint,handoff_deadline bigint,office_session_id text,capability_hash text)',
  ])(await db.exec('CREATE '+temporary+'TABLE '+sql));
  (await db.exec("INSERT INTO provider_source_bindings VALUES('doc','drive','remote');INSERT INTO provider_connections VALUES('drive',1,'google',1);INSERT INTO app_state VALUES(1,0);INSERT INTO resources VALUES('doc',NULL,0,0)"));
  const planner=new GoogleGrantPlanner(db);
  (await planner.plan('remote'));
  assert.deepEqual((await db.prepare('SELECT * FROM provider_google_export_rules').get()),{reference:'remote',connection_id:'drive',connection_revision:1,desired:0,state:'pending'});
  (await db.exec("UPDATE provider_google_export_rules SET state='unknown';UPDATE provider_connections SET revision=2;UPDATE app_state SET export_disabled=1"));
  (await planner.plan('remote'));
  assert.deepEqual((await db.prepare('SELECT * FROM provider_google_export_rules').get()),{reference:'remote',connection_id:'drive',connection_revision:1,desired:1,state:'unknown'});
  (await db.exec("UPDATE provider_google_export_rules SET state='synced'"));
  (await planner.plan('remote'));
  assert.deepEqual((await db.prepare('SELECT * FROM provider_google_export_rules').get()),{reference:'remote',connection_id:'drive',connection_revision:2,desired:1,state:'pending'});
  (await db.exec("UPDATE provider_google_export_rules SET state='synced'"));
  (await planner.plan('remote'));
  assert.equal((await db.prepare('SELECT state FROM provider_google_export_rules').get()).state,'synced');
  (await db.exec("INSERT INTO office_openings VALUES('browser','expired','ready',1,NULL,500,NULL,NULL),('browser','future','ready',1,NULL,2000,NULL,NULL),('browser','claimed','ready',1,100,500,NULL,NULL)"));
  const openings=new OfficeOpenings(db,{clock:()=>1000});
  try{(await openings.cleanup());}finally{(await openings.close());}
  assert.deepEqual((await db.prepare('SELECT open_id,state FROM office_openings ORDER BY open_id').all()),[
   {open_id:'claimed',state:'ready'},
   {open_id:'expired',state:'cancelled'},
   {open_id:'future',state:'ready'},
  ]);
 }finally{raw.close();}
});
