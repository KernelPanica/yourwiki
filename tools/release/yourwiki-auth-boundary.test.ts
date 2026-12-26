import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {applicationId,migrations} from '../../apps/server/src/schema.ts';
import {retireLocalAuthMigration} from '../../apps/server/src/auth/retire-local-auth-schema.ts';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase} from '../../apps/server/src/database.ts';
import {buildApp} from '../../apps/server/src/app.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {AccessService} from '../../apps/server/src/access.ts';
import {bootstrap} from '../../apps/server/src/release/workspace.ts';

test('Wiki exposes no local login, invitation or password reset routes even without SSO configuration',async t=>{
 const db=(await openDatabase(':memory:')),app=(await buildApp({database:db,publicUrl:'https://wiki.test'}));
 t.after(async()=>{await app.close();(await db.close());});
 for(const [method,url] of [['POST','/api/auth/login'],['POST','/api/auth/reset-password'],['POST','/api/auth/accept-invitation'],['GET','/api/invitations'],['POST','/api/invitations'],['POST','/api/admin/invitations'],['POST','/api/admin/users/u/password-reset']] as const){
  const result=await app.inject({method,url});assert.equal(result.statusCode,404,url);
 }
 const options=await app.inject('/api/auth/options');assert.equal(options.json().mode,'yourspace');assert.equal(options.json().available,false);
});

test('admin retains local roles and group memberships without invitation capabilities',async t=>{
 const db=(await openDatabase(':memory:'));(await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga'),('reader','reader','Reader','!','member');INSERT INTO groups(id,name) VALUES('g','Readers');"));
 const app=(await buildApp({database:db,publicUrl:'https://wiki.test'})),session=(await createSession(db,'admin')),headers={cookie:'yourwiki_v2_session='+session.token,origin:'https://wiki.test','x-csrf-token':session.csrf};
 t.after(async()=>{await app.close();(await db.close());});
 const saved=await app.inject({method:'PUT',url:'/api/admin/users/reader/groups',headers,payload:{groups:['g']}});assert.equal(saved.statusCode,200,saved.body);
 const result=await app.inject({url:'/api/admin/overview',headers}),value=result.json();assert.equal(result.statusCode,200);assert.equal(value.role,'giga');assert.equal(value.memberships[0].groupId,'g');assert.equal('invitations' in value,false);assert.equal('inviteGroups' in value,false);assert.equal('canInvite' in value.users[0],false);
 (await db.exec("INSERT INTO resources(id,kind,owner_id,group_id) VALUES('folder','folder','admin','g');"));
 const aclResponse=await app.inject({url:'/api/admin/resources/folder/acl',headers}),acl=aclResponse.json();
 const edited=await app.inject({method:'PUT',url:'/api/admin/resources/folder/acl',headers,payload:{baseEpoch:acl.baseEpoch,inheritPermissions:false,exportDisabled:false,groupOnly:true,policy:acl.effectivePolicy,groupPolicies:{g:{read:true,write:false}},userPolicies:{}}});
 assert.equal(edited.statusCode,200,edited.body);const access=new AccessService(db);assert.equal((await access.allows('reader','folder','read')),true);assert.equal((await access.allows('reader','folder','write')),false);
 const rejected=await app.inject({method:'PATCH',url:'/api/admin/users/reader',headers,payload:{baseRevision:value.users.find((u:any)=>u.id==='reader').revision,canInvite:true}});assert.equal(rejected.statusCode,400);
});

test('new workspaces store only a disabled credential marker and reject password hashes',async t=>{
 const root=await mkdtemp(join(tmpdir(),'wiki-auth-boundary-'));t.after(async ()=>(await rm(root,{recursive:true,force:true})));
 await bootstrap(root,{username:'admin',displayName:'Admin',publicUrl:'https://wiki.test'} as any);
 const db=(await openDatabase(join(root,'workspace/database.sqlite3')));t.after(async ()=>(await db.close()));
 assert.equal(((await db.prepare('SELECT password_hash FROM users').get()) as any).password_hash,'!');
 await assert.rejects(async ()=>(await db.prepare("UPDATE users SET password_hash='pbkdf2_sha256$1000000$salt$hash'").run()),/YOURSPACE_ONLY/);
 await assert.rejects(async ()=>(await db.prepare("INSERT INTO users(id,username,display_name,password_hash) VALUES('x','x','X','hash')").run()),/YOURSPACE_ONLY/);
});

test('upgrade clears legacy credentials and reset attempts while preserving Wiki IDs, groups and ACLs',async t=>{
 const root=await mkdtemp(join(tmpdir(),'wiki-auth-upgrade-')),path=join(root,'database.sqlite3');t.after(async ()=>(await rm(root,{recursive:true,force:true})));
 const Sqlite=createRequire(new URL('../../apps/server/package.json',import.meta.url))('better-sqlite3');
 const historical=new Sqlite(path);
 const retirementIndex=migrations.indexOf(retireLocalAuthMigration);
 assert.ok(retirementIndex>0);
 historical.pragma('foreign_keys = OFF');
 historical.pragma('application_id = '+applicationId);
 historical.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL)');
 for(const [index,sql] of migrations.slice(0,retirementIndex).entries()){
  historical.exec(sql);
  historical.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(index+1,createHash('sha256').update(sql).digest('hex'));
 }
 let db=historical;
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','legacy-hash','giga');INSERT INTO groups(id,name) VALUES('g','Group');INSERT INTO memberships VALUES('admin','g');INSERT INTO resources(id,kind,owner_id,group_id) VALUES('f','folder','admin','g');INSERT INTO yourspace_identities VALUES('https://space.test','central-admin','admin');INSERT INTO invitations(id,token_hash,creator_id,groups_json,expires_at,max_uses,created_at) VALUES('invite','token','admin','[]',9999999999999,1,1);INSERT INTO password_reset_links VALUES('admin','reset-token',1,'admin',1,1,9999999999999);"));
 const policy=((await db.prepare("SELECT policy FROM resources WHERE id='f'").get()) as any).policy;(await db.close());
 db=(await openDatabase(path));try{
 assert.equal(((await db.prepare("SELECT password_hash FROM users WHERE id='admin'").get()) as any).password_hash,'!');
 assert.equal(((await db.prepare('SELECT count(*) n FROM memberships').get()) as any).n,1);
 assert.equal(((await db.prepare("SELECT subject FROM yourspace_identities WHERE user_id='admin'").get()) as any).subject,'central-admin');
 assert.equal(((await db.prepare("SELECT policy FROM resources WHERE id='f'").get()) as any).policy,policy);
 assert.equal(((await db.prepare('SELECT count(*) n FROM password_reset_links').get()) as any).n,0);
 assert.equal(((await db.prepare('SELECT revoked FROM invitations').get()) as any).revoked,1);
 assert.deepEqual((await db.pragma('foreign_key_check')),[]);
 }finally{(await db.close());}
});
