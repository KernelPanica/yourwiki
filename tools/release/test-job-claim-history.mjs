import {test} from 'node:test';import assert from 'node:assert/strict';import {openDatabase} from '../../apps/server/src/database.ts';import {JobQueue} from '../../apps/server/src/jobs.ts';
async function fixture(t){const db=(await openDatabase(':memory:'));t.after(async ()=>(await db.close()));return {db,queue:new JobQueue(db)};}
test('claim uses active-only indexes despite a large completed history',async t=>{
 const {db,queue}=(await fixture(t));(await db.exec(`WITH RECURSIVE n(i) AS(SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100000) INSERT INTO jobs(id,kind,dedupe_key,payload,state,available_at,max_attempts,created_at) SELECT 'history-'||i,'provider.pull','history-'||i,'{}','succeeded',0,5,i FROM n;`));
 const id=(await queue.enqueue({kind:'provider.pull',key:'due',payload:{documentId:'test'}},200000)),queries=[];const prepare=db.prepare.bind(db);
 db.prepare=function(sql){if(sql.startsWith('SELECT * FROM jobs ')||sql.startsWith('UPDATE jobs ')&&sql.includes('RETRY_EXHAUSTED'))queries.push(sql);return prepare(sql);};
 assert.equal((await queue.claim(200000,30000,'provider.pull')).id,id);
 assert.equal(queries.length,2);for(const sql of queries){const params=sql.startsWith('SELECT')?[200000,200000,'provider.pull']:[200000,'provider.pull'];const plan=(await prepare('EXPLAIN QUERY PLAN '+sql).all(...params)).map(r=>r.detail).join('\n');assert.match(plan,/jobs_active_/);assert.doesNotMatch(plan,/sqlite_autoindex_jobs_2|TEMP B-TREE/);}
 assert.equal((await prepare("SELECT COUNT(*) n FROM jobs WHERE state='succeeded'").get()).n,100000);
});
test('active filtering preserves due times, expired leases, exhausted attempts and kind selection',async t=>{
 const {db,queue}=(await fixture(t));const future=(await queue.enqueue({kind:'preview.prepare',key:'future',payload:{}},5000)),expired=(await queue.enqueue({kind:'provider.pull',key:'expired',payload:{}},1)),exhausted=(await queue.enqueue({kind:'provider.pull',key:'exhausted',payload:{},maxAttempts:1},2)),other=(await queue.enqueue({kind:'preview.prepare',key:'other',payload:{}},3));
 (await db.prepare("UPDATE jobs SET state='running',lease_token='old',lease_until=5 WHERE id=?").run(expired));(await db.prepare('UPDATE jobs SET attempts=1 WHERE id=?').run(exhausted));
 const claim=(await queue.claim(100,30000,'provider.pull'));assert.equal(claim.id,expired);assert.equal(claim.reclaimed,true);assert.equal((await queue.owns(claim,100)),true);assert.equal((await queue.claim(100,30000,'provider.pull')),null);
 assert.equal((await db.prepare('SELECT state FROM jobs WHERE id=?').get(exhausted)).state,'failed');assert.equal((await queue.claim(100,30000)).id,other);assert.equal((await db.prepare('SELECT state FROM jobs WHERE id=?').get(future)).state,'queued');
});
