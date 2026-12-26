import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import {openDatabase} from '../src/database.ts';
import {buildApp} from '../src/app.ts';
import {createSession} from '../src/auth/sessions.ts';

const obsolete=['sessionHours','loginAttempts','loginWindowMinutes','session_hours','login_attempts','login_window_minutes'];
async function fixture(t:TestContext){
 const db=await openDatabase(':memory:');
 await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga'),('simple','simple','Simple','!','simple'),('member','member','Member','!','member')");
 const app=await buildApp({database:db,publicUrl:'https://wiki.test'});await app.ready();
 t.after(async()=>{await app.close();await db.close();});
 const headers=async(id:string)=>{const s=await createSession(db,id);return {cookie:'yourwiki_v2_session='+s.token,origin:'https://wiki.test','x-csrf-token':s.csrf};};
 const admin=await headers('admin');
 const overview=async()=>{const r=await app.inject({url:'/api/admin/overview',headers:admin});assert.equal(r.statusCode,200,r.body);return r.json().settings;};
 const put=(payload:Record<string,unknown>,h=admin)=>app.inject({method:'PUT',url:'/api/admin/site-settings',headers:h,payload});
 const snapshot=async()=>({site:await db.prepare('SELECT * FROM administration_state').all(),app:await db.prepare('SELECT * FROM app_state').all(),audit:await db.prepare('SELECT * FROM administration_audit').all()});
 return {db,headers,admin,overview,put,snapshot};
}

test('administration omits auth policy and rejects obsolete parameters without mutations',async t=>{
 const {overview,put,snapshot}=await fixture(t),settings=await overview(),before=await snapshot();
 for(const field of obsolete){
  assert.equal(Object.hasOwn(settings,field),false,field);
  for(const value of [12,null]){
   const response=await put({baseRevision:settings.revision,name:'Must not change',[field]:value});
   assert.equal(response.statusCode,400,response.body);assert.equal(response.json().code,'INVALID_REQUEST');
   assert.deepEqual(await snapshot(),before);
  }
 }
});

test('site settings retain revision, authorization, CSRF and unrelated settings',async t=>{
 const {db,headers,admin,overview,put,snapshot}=await fixture(t),settings=await overview(),before=await snapshot();
 for(const role of ['simple','member']){const r=await put({baseRevision:settings.revision,name:'Denied'},await headers(role));assert.equal(r.statusCode,403);assert.equal(r.json().code,'ACCESS_DENIED');}
 const csrf=await put({baseRevision:settings.revision,name:'Denied'},{...admin,'x-csrf-token':'invalid'});assert.equal(csrf.statusCode,403);assert.equal(csrf.json().code,'CSRF_REJECTED');
 const stale=await put({baseRevision:-1,name:'Denied'});assert.equal(stale.statusCode,409);assert.equal(stale.json().code,'CONFLICT');
 assert.deepEqual(await snapshot(),before);
 const policy={everyone:{read:true,write:false}};
 const result=await put({baseRevision:settings.revision,name:'Wiki',description:'Description',documentLimitBytes:123456,imageLimitBytes:654321,exportDisabled:true,defaultPolicy:policy});
 assert.equal(result.statusCode,200,result.body);const saved=result.json();
 assert.equal(saved.name,'Wiki');assert.equal(saved.description,'Description');assert.equal(saved.document_limit_bytes,123456);assert.equal(saved.image_limit_bytes,654321);assert.equal(saved.exportDisabled,1);assert.deepEqual(JSON.parse(saved.defaultPolicy),policy);assert.equal(saved.revision,settings.revision+1);
 for(const field of obsolete)assert.equal(Object.hasOwn(saved,field),false);
 const after=await snapshot();
 for(const field of ['session_hours','login_attempts','login_window_minutes'])assert.equal((after.app[0] as Record<string,unknown>)[field],(before.app[0] as Record<string,unknown>)[field]);
 assert.equal((await db.prepare('SELECT * FROM administration_audit').all()).length,1);
});
