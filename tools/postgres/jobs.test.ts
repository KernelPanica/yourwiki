import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from './node_modules/pg/lib/index.js';
import {PostgresJobQueue} from '../../apps/server/src/postgres/jobs.ts';
const url=process.env.YOURWIKI_TEST_POSTGRES_URL;
test('workers share dedupe, claim exactly once, fence expired owners, retry and commit with documents',{skip:!url},async()=>{
 const pool=new pg.Pool({connectionString:url,max:8});
 const queue=new PostgresJobQueue(pool);
 const job={kind:'preview.build',key:'example',payload:{id:'fixture'},maxAttempts:3};
 try{
  const ids=await Promise.all(Array.from({length:8},async ()=>(await queue.enqueue(job,100))));
  assert.equal(new Set(ids).size,1);
  await assert.rejects(queue.enqueue({...job,payload:{id:'different'}},101),/Different payload/);
  const claims=await Promise.all(Array.from({length:8},async ()=>(await queue.claim(102,10,['preview.build']))));
  const valid=claims.filter(c=>c!==null);
  assert.equal(valid.length,1);const first=valid[0]!;
  assert.equal(first.reclaimed,false);
  assert.equal(await queue.renew(first,108,10),true);
  assert.equal(await queue.claim(117,10),null);
  const second=(await queue.claim(118,10))!;
  assert.equal(second.reclaimed,true);
  assert.equal(await queue.complete(first,119),false);
  assert.equal(await queue.owns(second,119),true);
  assert.equal(await queue.fail(second,'RETRY',120,5),true);
  assert.equal(await queue.claim(124,10),null);
  const third=(await queue.claim(125,10))!;
  assert.equal(third.attempts,3);
  assert.equal(await queue.claim(136,10),null);
  assert.equal((await queue.status(ids[0]))?.error_code,'RETRY_EXHAUSTED');
  const db=await pool.connect();try{
   await db.query('BEGIN');
   const txQueue=new PostgresJobQueue(db);
   const id=await txQueue.enqueue({...job,key:'rolled-back'},150);
   await db.query('ROLLBACK');
   assert.equal(await queue.status(id),null);
  }finally{db.release()}
  const other=await queue.enqueue({...job,key:'second'},200);
  const claim=(await queue.claim(201,10))!;
  assert.equal(await queue.complete(claim,205),true);
  assert.equal((await queue.status(other))?.state,'succeeded');
 }finally{await pool.end()}
});
