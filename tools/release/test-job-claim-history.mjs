import {test} from 'node:test';import assert from 'node:assert/strict';import {openDatabase} from '../../apps/server/src/database.ts';import {JobQueue} from '../../apps/server/src/jobs.ts';
function fixture(t){const db=openDatabase(':memory:');t.after(()=>db.close());return {db,queue:new JobQueue(db)};}
test('claim uses active-only indexes despite a large completed history',t=>{
 const {db,queue}=fixture(t);db.exec(`WITH RECURSIVE n(i) AS(SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100000) INSERT INTO jobs(id,kind,dedupe_key,payload,state,available_at,max_attempts,created_at) SELECT 'history-'||i,'provider.pull','history-'||i,'{}','succeeded',0,5,i FROM n;`);
 const id=queue.enqueue({kind:'provider.pull',key:'due',payload:{documentId:'test'}},200000),queries=[];const prepare=db.prepare.bind(db);
 db.prepare=function(sql){if(sql.startsWith('SELECT * FROM jobs ')||sql.startsWith('UPDATE jobs ')&&sql.includes('RETRY_EXHAUSTED'))queries.push(sql);return prepare(sql);};
 assert.equal(queue.claim(200000,30000,'provider.pull').id,id);
 assert.equal(queries.length,2);for(const sql of queries){const params=sql.startsWith('SELECT')?[200000,200000,'provider.pull']:[200000,'provider.pull'];const plan=prepare('EXPLAIN QUERY PLAN '+sql).all(...params).map(r=>r.detail).join('\n');assert.match(plan,/jobs_active_/);assert.doesNotMatch(plan,/sqlite_autoindex_jobs_2|TEMP B-TREE/);}
 assert.equal(prepare("SELECT COUNT(*) n FROM jobs WHERE state='succeeded'").get().n,100000);
});
test('active filtering preserves due times, expired leases, exhausted attempts and kind selection',t=>{
 const {db,queue}=fixture(t);const future=queue.enqueue({kind:'preview.prepare',key:'future',payload:{}},5000),expired=queue.enqueue({kind:'provider.pull',key:'expired',payload:{}},1),exhausted=queue.enqueue({kind:'provider.pull',key:'exhausted',payload:{},maxAttempts:1},2),other=queue.enqueue({kind:'preview.prepare',key:'other',payload:{}},3);
 db.prepare("UPDATE jobs SET state='running',lease_token='old',lease_until=5 WHERE id=?").run(expired);db.prepare('UPDATE jobs SET attempts=1 WHERE id=?').run(exhausted);
 const claim=queue.claim(100,30000,'provider.pull');assert.equal(claim.id,expired);assert.equal(claim.reclaimed,true);assert.equal(queue.owns(claim,100),true);assert.equal(queue.claim(100,30000,'provider.pull'),null);
 assert.equal(db.prepare('SELECT state FROM jobs WHERE id=?').get(exhausted).state,'failed');assert.equal(queue.claim(100,30000).id,other);assert.equal(db.prepare('SELECT state FROM jobs WHERE id=?').get(future).state,'queued');
});
