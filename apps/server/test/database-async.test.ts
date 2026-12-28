import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase,transaction,readTransaction,type Database} from '../src/database.ts';
import {PostgresDatabase} from '../src/postgres/runtime.ts';
import {initializePostgresProductSchema} from '../src/postgres/product-schema.ts';
function barrier(){let release!:()=>void;const promise=new Promise<void>(resolve=>{release=resolve;});return {promise,release};}
test('SQLite holds async commit and rollback boundaries while unrelated callers wait',async()=>{
 const db=await openDatabase(':memory:'),entered=barrier(),finish=barrier(),id=randomUUID();
 try{
  const writing=transaction(db,async()=>{await db.prepare('INSERT INTO groups(id,name) VALUES(?,?)').run(id,'pending');entered.release();await finish.promise;throw Error('rollback');});
  const rejected=assert.rejects(writing,/rollback/);await entered.promise;
  let observed=false;const reading=db.prepare('SELECT name FROM groups WHERE id=?').get(id).then(row=>{observed=true;return row;});
  await new Promise(resolve=>setTimeout(resolve,10));assert.equal(observed,false);finish.release();await rejected;assert.equal(await reading,undefined);
  await transaction(db,async()=>{await db.prepare('INSERT INTO groups(id,name) VALUES(?,?)').run(id,'committed');await assert.rejects(readTransaction(db,()=>db.prepare('UPDATE groups SET name=? WHERE id=?').run('forbidden',id)));});
  assert.equal((await db.prepare('SELECT name FROM groups WHERE id=?').get(id)).name,'committed');
 }finally{finish.release();await db.close();}
});
test('PostgreSQL waits without blocking timers and preserves an independent repeatable read snapshot',{skip:!process.env.YOURWIKI_TEST_PRODUCT_POSTGRES_URL},async()=>{
 const pg=new PostgresDatabase(process.env.YOURWIKI_TEST_PRODUCT_POSTGRES_URL!),db=pg as unknown as Database,id=randomUUID();let ticks=0;const timer=setInterval(()=>ticks++,5);
 try{
  await initializePostgresProductSchema(pg);await pg.query('SELECT pg_sleep(0.06)');assert.ok(ticks>1);
  await db.prepare('INSERT INTO groups(id,name) VALUES(?,?)').run(id,'before');
  await readTransaction(db,async()=>{assert.equal((await db.prepare('SELECT name FROM groups WHERE id=?').get(id)).name,'before');
   // Explicitly leave this async-local snapshot to exercise a second independent lease.
   const other=new PostgresDatabase(process.env.YOURWIKI_TEST_PRODUCT_POSTGRES_URL!);try{await other.prepare('UPDATE groups SET name=? WHERE id=?').run('after',id);}finally{await other.close();}
   assert.equal((await db.prepare('SELECT name FROM groups WHERE id=?').get(id)).name,'before');
   await assert.rejects(db.prepare('WITH changed AS (DELETE FROM groups WHERE id=? RETURNING *) SELECT * FROM changed').all(id),/Read transaction|read-only/);
  });
  assert.equal((await db.prepare('SELECT name FROM groups WHERE id=?').get(id)).name,'after');
 }finally{clearInterval(timer);await db.prepare('DELETE FROM groups WHERE id=?').run(id);await db.close();}
});
