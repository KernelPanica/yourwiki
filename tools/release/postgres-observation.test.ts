import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PostgresDatabase} from '../../apps/server/src/postgres/runtime.ts';
import {readTransaction,type Database} from '../../apps/server/src/database.ts';
const url=process.env.YOURWIKI_TEST_OBSERVATION_POSTGRES_URL;
test('read snapshots do not wait for the document writer', {skip:!url}, async()=>{
 const db=new PostgresDatabase(url!),writer=new PostgresDatabase(url!);
 try {
  db.exec('CREATE TEMP TABLE snapshot_probe(id integer)');
  db.exec("SET lock_timeout='300ms'");
  const sql=db as unknown as Database;
  writer.transaction(()=>{
   const snapshot=()=>readTransaction(sql,()=>db.query('SHOW transaction_read_only').rows[0][0]);
   assert.equal(snapshot(),'on');
   assert.throws(()=>readTransaction(sql,()=>sql.prepare('DELETE FROM snapshot_probe').run()));
   assert.equal(db.query('SHOW transaction_read_only').rows[0][0],'off');
  })();
 }finally{await db.close();await writer.close();}
});
