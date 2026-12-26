import {test} from 'node:test';
import assert from 'node:assert/strict';
import Sqlite from 'better-sqlite3';
import {DEFAULT_SESSION_LIFETIME,externalSessionMaxHours,loginSessionLifetime} from './session-policy.ts';
import {sessionPolicyMigration} from './session-policy-schema.ts';
test('a signed session deadline takes precedence and an access-only session ends with its token',()=>{
 const now=1700000000000,identity={refreshToken:'test',expiresAt:now+600000};
 assert.equal(loginSessionLifetime({...identity,sessionExpiresAt:now+7200000},now),7200000);
 assert.equal(loginSessionLifetime({...identity,sessionExpiresAt:now+35*86400000},now),35*86400000);
 assert.equal(loginSessionLifetime({...identity,sessionExpiresAt:now-1},now),0);
 assert.equal(loginSessionLifetime({expiresAt:now+600000,sessionExpiresAt:now+7200000},now),600000);
 assert.equal(loginSessionLifetime({expiresAt:now+7200000,sessionExpiresAt:now+600000},now),600000);
});
test('older providers without a session claim retain a fixed fallback from the original login',()=>{
 const now=1700000000000,identity={refreshToken:'test',expiresAt:now+600000};
 assert.equal(loginSessionLifetime(identity,now),DEFAULT_SESSION_LIFETIME);
 assert.equal(loginSessionLifetime({...identity,authenticatedAt:now-86400000},now),13*86400000);
 assert.equal(loginSessionLifetime({...identity,authenticatedAt:now+1000},now),DEFAULT_SESSION_LIFETIME);
 assert.equal(loginSessionLifetime({...identity,authenticatedAt:now-14*86400000},now),0);
 assert.equal(loginSessionLifetime({expiresAt:now+600000},now),600000);
});
test('only external OIDC uses the installation cap and cannot outlive an access-only token',()=>{
 const now=1700000000000,identity={expiresAt:now+600000,authenticatedAt:now-3600000};
 assert.equal(externalSessionMaxHours(undefined),336);
 for (const bad of ['0','721','1.5','bad']) assert.throws(()=>externalSessionMaxHours(bad));
 assert.equal(loginSessionLifetime({...identity,refreshToken:'test'},now,externalSessionMaxHours('2')),3600000);
 assert.equal(loginSessionLifetime(identity,now,2),600000);
 assert.equal(loginSessionLifetime({...identity,refreshToken:'test'},now,1),0);
});
test('upgrade changes only untouched former defaults and is idempotent',()=>{
 for(const [hours,revision,audit,expected] of [[24,0,false,336],[8,0,false,8],[24,1,true,24],[24,0,true,24],[24,1,false,24]]){
  const db=new Sqlite(':memory:');
  try{
   db.exec('CREATE TABLE app_state(id INTEGER,session_hours INTEGER); CREATE TABLE administration_state(id INTEGER,revision INTEGER); CREATE TABLE administration_audit(action TEXT);');
   db.prepare('INSERT INTO app_state VALUES(1,?)').run(hours);
   db.prepare('INSERT INTO administration_state VALUES(1,?)').run(revision);
   if(audit)db.exec("INSERT INTO administration_audit VALUES('settings.update')");
   db.exec(sessionPolicyMigration);db.exec(sessionPolicyMigration);
   assert.equal((db.prepare('SELECT session_hours FROM app_state').get() as any).session_hours,expected);
  }finally{db.close();}
 }
});
