import {test} from 'node:test';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Fastify from 'fastify';
import {registerWeb} from '../src/web-routes.ts';
import {SiteProducts} from '../src/site-products.ts';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/database.ts';
import {Administration} from '../src/administration/service.ts';
import {UserPurge} from '../src/administration/user-purge.ts';
import {buildApp} from '../src/app.ts';

async function fixture(){
 const db=(await openDatabase(':memory:'));
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga'),('reader','reader','Reader','!','member');INSERT INTO groups(id,name) VALUES('g','Readers');INSERT INTO memberships VALUES('reader','g');INSERT INTO resources(id,kind,owner_id,group_id,group_policies) VALUES('folder','folder','admin','g','{\"g\":{\"read\":true,\"write\":false}}');INSERT INTO invitations(id,token_hash,creator_id,groups_json,expires_at,max_uses,created_at,revoked,trashed_at) VALUES('invite','token','reader','[\"g\"]',9999999999999,1,1,1,2);INSERT INTO local_trash(id,kind,object_id,name,details,deleted_by,deleted_at) VALUES('legacy','invite','invite','Legacy invitation','{\"revoked\":0}','admin',2);INSERT INTO administration_audit(actor_id,action,target,created_at) VALUES('admin','trash.invite','invite',2);"));
 return db;
}

(test('historical invitation trash stays hidden and cannot be restored or purged',async t=>{
 const db=(await fixture());t.after(async ()=>(await db.close()));const admin=new Administration(db);
 assert.deepEqual((await admin.listTrash('admin')).items,[]);
 await assert.rejects(async ()=>(await admin.confirmation('admin','invite','invite')),/INVALID_REQUEST/);
 await assert.rejects(async ()=>(await admin.trash('admin','invite','invite',{confirmation:''})),/INVALID_REQUEST/);
 await assert.rejects(async ()=>(await admin.restore('admin','legacy')),/NOT_FOUND/);
 await assert.rejects(async ()=>(await admin.purge('admin','legacy',{confirmName:'Legacy invitation'})),/NOT_FOUND/);
 assert.deepEqual((await db.prepare('SELECT revoked,trashed_at FROM invitations').get()),{revoked:1,trashed_at:2});
 assert.deepEqual((await db.prepare('SELECT restored_at,purged_at FROM local_trash').get()),{restored_at:null,purged_at:null});
 assert.equal(((await db.prepare('SELECT count(*) AS n FROM administration_audit').get()) as any).n,1);
 assert.deepEqual((await db.prepare('SELECT * FROM memberships').all()),[{user_id:'reader',group_id:'g'}]);
 assert.equal((await admin.access.allows('reader','folder','read')),true);
 assert.equal((await admin.access.allows('reader','folder','write')),false);
}));

(test('group trash and restore retain local membership and access behavior',async t=>{
 const db=(await fixture());t.after(async ()=>(await db.close()));const admin=new Administration(db);
 const confirmation=(await admin.confirmation('admin','group','g'));
 const entry=(await admin.trash('admin','group','g',confirmation));
 assert.deepEqual((await admin.listTrash('admin')).items.map((item:any)=>item.id),[entry.id]);
 assert.deepEqual((await db.prepare('SELECT * FROM memberships').all()),[]);
 (await admin.restore('admin',entry.id));
 assert.deepEqual((await db.prepare('SELECT * FROM memberships').all()),[{user_id:'reader',group_id:'g'}]);
 assert.equal((await admin.access.allows('reader','folder','read')),true);
 assert.equal((await admin.access.allows('reader','folder','write')),false);
}));

(test('user purge no longer reads or mutates retired invitation tables',async t=>{
 const db=(await fixture());t.after(async ()=>(await db.close()));
 (await db.exec("UPDATE users SET purged_at=3,active=0 WHERE id='reader';DROP TABLE user_invite_groups;DROP TABLE invitations;"));
 assert.deepEqual((await new UserPurge(db).detach('reader')),{googleCleanup:'complete'});
 assert.deepEqual((await db.prepare('SELECT * FROM memberships').all()),[]);
 assert.equal(((await db.prepare("SELECT count(*) AS n FROM local_trash WHERE kind='invite'").get()) as any).n,1);
}));

(test('retired invitation API endpoints remain absent',async t=>{
 const db=(await fixture());assert.equal('createUser' in new Administration(db),false);const app=(await buildApp({database:db,publicUrl:'https://wiki.test'}));
 t.after(async()=>{await app.close();(await db.close());});
 for(const [method,url] of [['POST','/api/auth/accept-invitation'],['GET','/api/invitations'],['POST','/api/invitations'],['POST','/api/admin/invitations']] as const){
  assert.equal((await app.inject({method,url})).statusCode,404,url);
 }
}));


(test('public invitation pages are absent while the Wiki home remains available',async t=>{
 const root=await mkdtemp(join(tmpdir(),'wiki-invite-retirement-'));
 await writeFile(join(root,'index.html'),'<html><head></head><body></body></html>');
 await writeFile(join(root,'manifest.json'),'{"assets":{}}');
 const app=Fastify(),products=new SiteProducts('https://space.test','https://wiki.test',{fetch:async()=>Response.json({products:[]})});
 registerWeb(app,root,undefined,products);
 t.after(async()=>{await app.close();await products.close();await rm(root,{recursive:true,force:true});});
 assert.equal((await app.inject('/')).statusCode,200);
 for(const url of ['/invite','/invite/token','/invite?token=legacy'])assert.equal((await app.inject(url)).statusCode,404,url);
}));
