import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {bindPostgresParameters} from './runtime-sql.ts';
import {PostgresDatabase} from './runtime.ts';
import {initializePostgresProductSchema,assertPostgresProductSchema} from './product-schema.ts';
import {transaction,readTransaction,type Database} from '../database.ts';
import {DocumentService} from '../documents.ts';
import {AccessService} from '../access.ts';
import {Administration} from '../administration/service.ts';
import {JobQueue} from '../jobs.ts';
import type {BlobStore} from '../storage/blobs.ts';

(test('generic binding preserves repository SQL and quoted values',()=>{
 assert.equal(bindPostgresParameters(`SELECT '?' AS "lastId",? -- ?
 /* ? */ WHERE id IS NOT DISTINCT FROM ?`),`SELECT '?' AS "lastId",$1 -- ?
 /* ? */ WHERE id IS NOT DISTINCT FROM $2`);
 assert.equal(bindPostgresParameters('SELECT $$?$$,$tag$?$tag$,?'),'SELECT $$?$$,$tag$?$tag$,$1');
 assert.equal(bindPostgresParameters("SELECT json_extract(receipt,'$.changed'),MAX(a,?),offset AS lastId FROM sqlite_master"),"SELECT json_extract(receipt,'$.changed'),MAX(a,$1),offset AS lastId FROM sqlite_master");
}));

(test('actual PostgreSQL runs product create/save/access/library/jobs and transaction guards', {skip:!process.env.YOURWIKI_TEST_PRODUCT_POSTGRES_URL},async ()=>{
 const pg=new PostgresDatabase(process.env.YOURWIKI_TEST_PRODUCT_POSTGRES_URL!);
 const db=pg as unknown as Database;
 try {
  (await initializePostgresProductSchema(pg)); (await assertPostgresProductSchema(pg));
  const user=randomUUID(), group=randomUUID(), username='runtime-'+user;
  const rollback=new Error('Rollback disposable product fixture');
  await assert.rejects(async ()=>(await transaction(db,async ()=>{
   (await db.prepare("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES(?,?,?,'!','giga')").run(user,username,'Runtime'));
   (await db.prepare('INSERT INTO groups(id,name) VALUES(?,?)').run(group,'Runtime'));
   assert.equal((await db.prepare('INSERT INTO memberships(user_id,group_id) VALUES(?,?) ON CONFLICT DO NOTHING').run(user,group)).changes,1);
   assert.equal((await db.prepare('INSERT INTO memberships(user_id,group_id) VALUES(?,?) ON CONFLICT DO NOTHING').run(user,group)).changes,0);
   assert.ok((await db.prepare('SELECT 1 FROM users WHERE lower(username)=lower(?)').get(username.toUpperCase())));
   const service=new DocumentService(db,{} as BlobStore), result=(await service.commitPreparedCreate({userId:user,parentId:null,groupId:group,title:'Runtime.md',format:'md',localOnly:true},{digest:'a'.repeat(64),size:5}));
   assert.equal(result.revision,1); assert.equal((await new AccessService(db).allows(user,result.documentId,'write')),true);
   assert.equal((await service.commitPreparedSave({userId:user,documentId:result.documentId,baseRevision:1},{digest:'b'.repeat(64),size:6})).revision,2);
   assert.ok((await new Administration(db).library(user,null)).items.some(item=>(item as {id?:string}).id===result.documentId));
   const queue=new JobQueue(db),claim=(await queue.claim(Date.now(),60000)); assert.ok(claim);assert.equal((await queue.owns(claim)),true); assert.equal((await queue.complete(claim)),true);
   await assert.rejects(async ()=>(await readTransaction(db,async ()=>(await db.prepare('UPDATE groups SET name=? WHERE id=?').run('forbidden',group)))),/Read transaction|read-only/);
   assert.equal(((await db.prepare('SELECT name FROM groups WHERE id=?').get(group)) as {name:string}).name,'Runtime');
   await assert.rejects(async ()=>(await transaction(db,async ()=>{(await db.prepare('UPDATE groups SET name=? WHERE id=?').run('nested',group));throw Error('nested rollback');})),/nested rollback/);
   assert.equal(((await db.prepare('SELECT name FROM groups WHERE id=?').get(group)) as {name:string}).name,'Runtime');
   throw rollback;
  })),error=>error===rollback);
  assert.equal((await db.prepare('SELECT 1 FROM users WHERE id=?').get(user)),undefined);
  await db.transaction(async()=>{await Promise.resolve();}).immediate();
  await assert.rejects(async ()=>(await readTransaction(db,async ()=>(await db.prepare('WITH changed AS (DELETE FROM jobs RETURNING *) SELECT * FROM changed').all()))),/Read transaction|read-only/);
 } finally {(await pg.close());}
}));
