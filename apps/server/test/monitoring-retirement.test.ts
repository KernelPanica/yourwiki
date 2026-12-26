import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/database.ts';
import {buildApp} from '../src/app.ts';

(test('retired monitoring has no API or collection and preserves historical telemetry and audit',async t=>{
 const db=(await openDatabase(':memory:'));
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga')"));
 (await db.prepare('INSERT INTO monitoring_samples(created_at,data) VALUES(?,?)').run(1,'{"historical":true}'));
 (await db.prepare('INSERT INTO monitoring_logs(created_at,level,method,route,status,duration_ms,request_id) VALUES(?,?,?,?,?,?,?)').run(1,'warn','POST','/historical',400,1,'historical'));
 (await db.prepare('INSERT INTO administration_audit(actor_id,action,target,created_at) VALUES(?,?,?,?)').run('admin','historical','*',1));
 const historical=async ()=>({samples:(await db.prepare('SELECT * FROM monitoring_samples').all()),logs:(await db.prepare('SELECT * FROM monitoring_logs').all()),audit:(await db.prepare('SELECT * FROM administration_audit').all())});
 const before=(await historical()),app=(await buildApp({database:db,readiness:async()=>true}));
 t.after(async()=>{await app.close();(await db.close());});
 for(const suffix of ['', '/history','/logs','/audit']){
  const response=await app.inject('/api/admin/monitoring'+suffix);
  assert.equal(response.statusCode,404,response.body);
  assert.equal(response.json().code,'NOT_FOUND');
 }
 assert.equal((await app.inject({method:'POST',url:'/retirement-probe',payload:{}})).statusCode,404);
 assert.equal((await app.inject('/health/')).statusCode,200);
 assert.equal((await app.inject('/ready/')).statusCode,200);
 await app.close();
 assert.deepEqual((await historical()),before);
 assert.ok((await db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='administration_audit_time'").get()));
}));
