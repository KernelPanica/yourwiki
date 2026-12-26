import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PostgresDatabase} from '../../apps/server/src/postgres/runtime.ts';
import {readTransaction,type Database} from '../../apps/server/src/database.ts';
const url=process.env.YOURWIKI_TEST_OBSERVATION_POSTGRES_URL;
test('read snapshots do not wait for the document writer', {skip:!url}, async()=>{
 const db=new PostgresDatabase(url!),writer=new PostgresDatabase(url!);
 try {
  (await db.exec('CREATE TEMP TABLE snapshot_probe(id integer)'));
  (await db.exec("SET lock_timeout='300ms'"));
  const sql=db as unknown as Database;
  (await writer.transaction(async ()=>{
   const snapshot=async ()=>(await readTransaction(sql,async ()=>(await db.query('SHOW transaction_read_only')).rows[0][0]));
   assert.equal((await snapshot()),'on');
   await assert.rejects(async ()=>(await readTransaction(sql,async ()=>(await sql.prepare('DELETE FROM snapshot_probe').run()))));
   assert.equal((await db.query('SHOW transaction_read_only')).rows[0][0],'off');
  })());
 }finally{await db.close();await writer.close();}
});
