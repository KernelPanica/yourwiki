import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PostgresDatabase} from './runtime.ts';
import {initializePostgresProductSchema,assertPostgresProductSchema,type ProductSchemaDatabase} from './product-schema.ts';
import {productSchemaObjectCounts} from './product-schema.generated.ts';

// This suite requires its own empty disposable database; it never resets a database.
const url=process.env.YOURWIKI_POSTGRES_SCHEMA_TEST_URL;
test('full PostgreSQL schema, marker, restart validation, guards and atomic history accounting',{skip:!url},()=>{
 const db:ProductSchemaDatabase & {close():void}=new PostgresDatabase(url!);
 try{
  assert.equal(db.prepare("SELECT count(*) n FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'").get().n,0,'Use an empty disposable database');
  db.exec('CREATE TABLE foreign_application(id integer)');
  assert.throws(()=>initializePostgresProductSchema(db),/foreign or legacy/);
  assert.equal(db.prepare("SELECT to_regclass('public.yourwiki_product_state') AS marker").get().marker,null);
  db.exec('DROP TABLE foreign_application');
  initializePostgresProductSchema(db);initializePostgresProductSchema(db);assertPostgresProductSchema(db);
  assert.equal(db.prepare('SELECT count(*) n FROM pg_trigger WHERE NOT tgisinternal').get().n,productSchemaObjectCounts.triggers);
  assert.equal(db.prepare("SELECT count(*) n FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'").get().n,productSchemaObjectCounts.tables+3);
  assert.deepEqual(db.prepare("SELECT json_extract('{\"a\":true}', '$.a') yes,json_extract('{\"a\":false}', '$.a') no").get(),{yes:'1',no:'0'});
  assert.equal(db.prepare("SELECT yourwiki_title_matches('Ａbc','abc') n").get().n,1);
  assert.deepEqual(db.prepare(`SELECT json_remove('{"a":1,"b":2}','$."a"') removed,json_type('{"a":1}','$."a"') kind`).get(),{removed:'{"b": 2}',kind:'integer'});
  assert.throws(()=>db.prepare("INSERT INTO users(id,username,display_name,password_hash) VALUES('u','u','U','password')").run(),/YOURSPACE_ONLY/);
  db.prepare("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('u','u','U','!','giga')").run();
  assert.throws(()=>db.prepare("UPDATE users SET active=0 WHERE id='u'").run(),/LAST_GIGA/);
  db.prepare("INSERT INTO groups(id,name) VALUES('g','G')").run();
  assert.throws(()=>db.prepare("INSERT INTO resources(id,kind,owner_id,group_id) VALUES('bad','document','missing','g')").run(),/foreign key/);
  db.prepare("INSERT INTO resources(id,kind,owner_id,group_id) VALUES('d','document','u','g')").run();
  db.prepare("INSERT INTO documents(id,title,format,created_at) VALUES('d','Doc','md',1)").run();
  const insert=db.prepare("INSERT INTO history_entries(document_id,kind,source_revision,digest,size,title,format,captured_by_name,created_at) VALUES('d','source',1,'digest',12,'Doc','md','U',1)");
  insert.run();insert.run();
  assert.deepEqual(db.prepare("SELECT total_bytes,entry_count FROM history_usage WHERE document_id='d'").get(),{total_bytes:24,entry_count:2});
  assert.equal(db.prepare('SELECT count(DISTINCT public_id) n FROM history_entries').get().n,2);
  assert.throws(()=>db.prepare("UPDATE history_entries SET title='changed'").run(),/immutable/);
  db.prepare('DELETE FROM history_entries WHERE id=1').run();
  assert.deepEqual(db.prepare("SELECT total_bytes,entry_count FROM history_usage WHERE document_id='d'").get(),{total_bytes:12,entry_count:1});
  db.prepare('DELETE FROM history_entries').run();
  assert.equal(db.prepare('SELECT count(*) n FROM history_usage').get().n,0);
  db.prepare("UPDATE yourwiki_product_migrations SET checksum='tampered' WHERE version=1").run();
  assert.throws(()=>assertPostgresProductSchema(db),/checksum mismatch/);
  assert.throws(()=>initializePostgresProductSchema(db),/checksum mismatch/);
  assert.equal(db.prepare('SELECT count(*) n FROM users').get().n,1);
 }finally{db.close();}
});
