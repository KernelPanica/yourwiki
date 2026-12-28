import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {TestContext} from 'node:test';
import {openDatabase} from '../src/database.ts';
import {buildApp} from '../src/app.ts';
import {createSession} from '../src/auth/sessions.ts';
import {Administration} from '../src/administration/service.ts';
import {DatabaseBusyError,isDatabaseContention,withDatabaseRetry} from '../src/database-contention.ts';

async function fixture(t:TestContext,exclusive=false){
 const directory=await mkdtemp(join(tmpdir(),'wiki-admin-contention-')),path=join(directory,'db.sqlite3'),db=(await openDatabase(path));
 if(exclusive)(await db.pragma('journal_mode=DELETE'));
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga'),('member','member','Member','!','member'); INSERT INTO groups(id,name) VALUES('g','Group');"));
 const admin=(await createSession(db,'admin')),member=(await createSession(db,'member')),headers={cookie:'yourwiki_v2_session='+admin.token,origin:'https://wiki.test','x-csrf-token':admin.csrf};
 const detail=(await new Administration(db).memberGroup('admin','g')),locker=(await openDatabase(path));if(exclusive)(await locker.pragma('journal_mode=DELETE'));const app=(await buildApp({database:db,publicUrl:'https://wiki.test'}));await app.ready();
 (await db.pragma('busy_timeout=20'));
 t.after(async()=>{if(locker.inTransaction)(await locker.exec('ROLLBACK'));await app.close();(await locker.close());(await db.close());await rm(directory,{recursive:true,force:true});});
 return {db,locker,app,headers,member,detail};
}

(test('group member save yields during a temporary writer lock and succeeds once',async t=>{
 const {db,locker,app,headers,detail}=await fixture(t);(await locker.exec('BEGIN IMMEDIATE'));
 let timeoutWhileYielding=-1;const release=setTimeout(async ()=>{timeoutWhileYielding=(await db.pragma('busy_timeout',{simple:true})) as number;(await locker.exec('ROLLBACK'));},70);t.after(()=>clearTimeout(release));
 const result=await app.inject({method:'PUT',url:'/api/admin/groups/g/members',headers,payload:{baseRevision:detail.revision,members:['member']}});
 assert.equal(result.statusCode,200,result.body);assert.deepEqual(result.json().members,['member']);
 assert.equal(timeoutWhileYielding,20);assert.equal((await db.pragma('busy_timeout',{simple:true})),20);
 assert.equal(((await db.prepare("SELECT count(*) AS n FROM administration_audit WHERE action='group.members.update'").get()) as {n:number}).n,1);
}));

(test('overview and group detail survive temporary exclusive read locks',async t=>{
 const {db,locker,app,headers}=await fixture(t,true);
 for(const url of ['/api/admin/overview','/api/admin/groups/g']){
  (await locker.exec('BEGIN EXCLUSIVE'));const release=setTimeout(async ()=>(await locker.exec('ROLLBACK')),70);
  try{const result=await app.inject({url,headers});assert.equal(result.statusCode,200,result.body);}finally{clearTimeout(release);if(locker.inTransaction)(await locker.exec('ROLLBACK'));}
  assert.equal((await db.pragma('busy_timeout',{simple:true})),20);
 }
}));

(test('membership and async user updates retry temporary writer locks',async t=>{
 const {db,locker,app,headers}=await fixture(t);
 for(const request of [{method:'PUT' as const,url:'/api/admin/users/member/groups',payload:{groups:['g']}},{method:'PATCH' as const,url:'/api/admin/users/member',payload:{baseRevision:1,displayName:'Updated',groups:[]}}]){
  (await locker.exec('BEGIN IMMEDIATE'));const release=setTimeout(async ()=>(await locker.exec('ROLLBACK')),70);
  try{const payload=request.method==='PATCH'?{...request.payload,baseMembershipRevision:((await new Administration(db).overview('admin')).users as {id:string;membershipRevision:string}[]).find(u=>u.id==='member')!.membershipRevision}:request.payload;const result=await app.inject({...request,payload,headers});assert.equal(result.statusCode,200,result.body);}finally{clearTimeout(release);if(locker.inTransaction)(await locker.exec('ROLLBACK'));}
  assert.equal((await db.pragma('busy_timeout',{simple:true})),20);
 }
 assert.equal(((await db.prepare("SELECT display_name FROM users WHERE id='member'").get()) as {display_name:string}).display_name,'Updated');
 assert.deepEqual((await db.prepare("SELECT * FROM memberships WHERE user_id='member'").all()),[]);
}));

(test('persistent contention returns bounded SERVER_BUSY and leaves data unchanged',async t=>{
 const {db,locker,app,headers,detail}=await fixture(t);(await locker.exec('BEGIN IMMEDIATE'));
 const start=performance.now(),result=await app.inject({method:'PUT',url:'/api/admin/groups/g/members',headers,payload:{baseRevision:detail.revision,members:['member']}}),elapsed=performance.now()-start;
 assert.equal(result.statusCode,503,result.body);assert.equal(result.json().code,'SERVER_BUSY');assert.ok(elapsed<1800,`bounded retry took ${elapsed}ms`);
 assert.deepEqual((await db.prepare('SELECT * FROM memberships').all()),[]);assert.equal(((await db.prepare('SELECT count(*) AS n FROM administration_audit').get()) as {n:number}).n,0);
 assert.equal((await db.pragma('busy_timeout',{simple:true})),20);
}));

(test('contention does not change role or CSRF authorization',async t=>{
 const {locker,app,headers,member}=await fixture(t);(await locker.exec('BEGIN IMMEDIATE'));const release=setTimeout(async ()=>(await locker.exec('ROLLBACK')),70);t.after(()=>clearTimeout(release));
 const denied=await app.inject({method:'PUT',url:'/api/admin/users/member/groups',headers:{...headers,cookie:'yourwiki_v2_session='+member.token,'x-csrf-token':member.csrf},payload:{groups:['g']}});
 assert.equal(denied.statusCode,403);assert.equal(denied.json().code,'ACCESS_DENIED');
 const csrf=await app.inject({method:'PUT',url:'/api/admin/users/member/groups',headers:{...headers,'x-csrf-token':'invalid'},payload:{groups:['g']}});
 assert.equal(csrf.statusCode,403);assert.equal(csrf.json().code,'CSRF_REJECTED');
}));

(test('retry helper retains timeout through the awaited attempt and does not retry unknown failures',async t=>{
 const db=(await openDatabase(':memory:'));t.after(async ()=>(await db.close()));(await db.pragma('busy_timeout=4321'));
 let attempts=0;
 const result=await withDatabaseRetry(db,async()=>{
  attempts++;assert.equal((await db.pragma('busy_timeout',{simple:true})),10);
  await Promise.resolve();assert.equal((await db.pragma('busy_timeout',{simple:true})),10);
  if(attempts===1)throw Object.assign(new Error('locked'),{code:'SQLITE_LOCKED_SHAREDCACHE'});
  return 'done';
 });
 assert.equal(result,'done');assert.equal(attempts,2);
 const unknown=Object.assign(new Error('sensitive text'),{code:'SQLITE_CONSTRAINT'});attempts=0;
 await assert.rejects((withDatabaseRetry(db,()=>{attempts++;throw unknown;})),error=>error===unknown);
 assert.equal(attempts,1);assert.equal((await db.pragma('busy_timeout',{simple:true})),4321);
 assert.equal(isDatabaseContention(unknown),false);assert.equal(isDatabaseContention(new DatabaseBusyError()),false);
}));

(test('unexpected database failures log only code, static route and request ID',async t=>{
 const {db,app,headers}=await fixture(t),logs:unknown[][]=[];
 t.mock.method(console,'error',(...args:unknown[])=>{logs.push(args);});
 (await db.exec('DROP TABLE folder_names'));
 const result=await app.inject({url:'/api/admin/groups/g',headers});assert.equal(result.statusCode,500);
 assert.equal(logs.length,1);
 assert.deepEqual(JSON.parse(logs[0]![0] as string),{event:'administration.error',code:'SQLITE_ERROR',route:'/api/admin/groups/:id',requestId:result.json().requestId});
}));
