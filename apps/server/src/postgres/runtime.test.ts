import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {translateProductSql} from './runtime-sql.ts';
import {PostgresDatabase} from './runtime.ts';
import {initializePostgresProductSchema,assertPostgresProductSchema} from './product-schema.ts';
import {transaction,readTransaction,type Database} from '../database.ts';
import {DocumentService} from '../documents.ts';
import {AccessService} from '../access.ts';
import {Administration} from '../administration/service.ts';
import {JobQueue} from '../jobs.ts';
import type {BlobStore} from '../storage/blobs.ts';

test('product SQL translates parameters, aliases, null equality, scalar functions and index hints',()=>{
 assert.equal(translateProductSql("SELECT '?' AS quoted,MAX(id) AS lastId FROM x ORDER BY lastId"),"SELECT '?' AS quoted,MAX(id) AS \"lastId\" FROM x ORDER BY \"lastId\"");
 assert.equal(translateProductSql('UPDATE jobs INDEXED BY jobs_active_order SET available_at=MAX(available_at,?) WHERE id IS ?'),'UPDATE jobs    SET available_at=GREATEST(available_at,$1) WHERE id IS NOT DISTINCT FROM $2');
 assert.equal(translateProductSql('INSERT OR IGNORE INTO upload_chunks(upload_id,offset) VALUES(?,?)'),'INSERT INTO upload_chunks(upload_id,"offset") VALUES($1,$2) ON CONFLICT DO NOTHING');
 assert.equal(translateProductSql("SELECT json_extract(receipt,'$.changed')=?"),"SELECT (json_extract(receipt,'$.changed'))::bigint=$1");
 assert.equal(translateProductSql("SELECT 'IS anything sqlite_master ?' AS literal,CAST(? AS TEXT) AS stringValue"), "SELECT 'IS anything sqlite_master ?' AS literal,CAST($1 AS TEXT) AS \"stringValue\"");
 assert.equal(translateProductSql('SELECT length(CAST(metadata_json AS BLOB)) AS bytes FROM history_import_entries'), 'SELECT octet_length(metadata_json) AS bytes FROM history_import_entries');
 assert.equal(translateProductSql('SELECT * FROM users WHERE username=? COLLATE NOCASE AND id=?'), 'SELECT * FROM users WHERE lower(username)=lower($1)   AND id=$2');
});

test('actual PostgreSQL runs product create/save/access/library/jobs and transaction guards', {skip:!process.env.YOURWIKI_TEST_PRODUCT_POSTGRES_URL},()=>{
 const pg=new PostgresDatabase(process.env.YOURWIKI_TEST_PRODUCT_POSTGRES_URL!);
 const db=pg as unknown as Database;
 try {
  initializePostgresProductSchema(pg); assertPostgresProductSchema(pg);
  const user=randomUUID(), group=randomUUID(), username='runtime-'+user;
  const rollback=new Error('Rollback disposable product fixture');
  assert.throws(()=>transaction(db,()=>{
   db.prepare("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES(?,?,?,'!','giga')").run(user,username,'Runtime');
   db.prepare('INSERT INTO groups(id,name) VALUES(?,?)').run(group,'Runtime');
   assert.equal(db.prepare('INSERT OR IGNORE INTO memberships(user_id,group_id) VALUES(?,?)').run(user,group).changes,1);
   assert.equal(db.prepare('INSERT OR IGNORE INTO memberships(user_id,group_id) VALUES(?,?)').run(user,group).changes,0);
   assert.ok(db.prepare('SELECT 1 FROM users WHERE username=? COLLATE NOCASE').get(username.toUpperCase()));
   const service=new DocumentService(db,{} as BlobStore), result=service.commitPreparedCreate({userId:user,parentId:null,groupId:group,title:'Runtime.md',format:'md',localOnly:true},{digest:'a'.repeat(64),size:5});
   assert.equal(result.revision,1); assert.equal(new AccessService(db).allows(user,result.documentId,'write'),true);
   assert.equal(service.commitPreparedSave({userId:user,documentId:result.documentId,baseRevision:1},{digest:'b'.repeat(64),size:6}).revision,2);
   assert.ok(new Administration(db).library(user,null).items.some(item=>(item as {id?:string}).id===result.documentId));
   const queue=new JobQueue(db),claim=queue.claim(Date.now(),60000); assert.ok(claim);assert.equal(queue.owns(claim),true); assert.equal(queue.complete(claim),true);
   assert.throws(()=>readTransaction(db,()=>db.prepare('UPDATE groups SET name=? WHERE id=?').run('forbidden',group)),/Read transaction/);
   assert.equal((db.prepare('SELECT name FROM groups WHERE id=?').get(group) as {name:string}).name,'Runtime');
   assert.throws(()=>transaction(db,()=>{db.prepare('UPDATE groups SET name=? WHERE id=?').run('nested',group);throw Error('nested rollback');}),/nested rollback/);
   assert.equal((db.prepare('SELECT name FROM groups WHERE id=?').get(group) as {name:string}).name,'Runtime');
   throw rollback;
  }),error=>error===rollback);
  assert.equal(db.prepare('SELECT 1 FROM users WHERE id=?').get(user),undefined);
  assert.throws(()=>db.transaction(async()=>{}).immediate(),/synchronous/);
  assert.throws(()=>readTransaction(db,()=>db.prepare('WITH changed AS (DELETE FROM jobs RETURNING *) SELECT * FROM changed').all()),/read-only/);
 } finally {pg.close();}
});
