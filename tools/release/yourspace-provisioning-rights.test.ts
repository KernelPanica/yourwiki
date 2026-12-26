import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase,transaction} from '../../apps/server/src/database.ts';
import {provisionYourspaceUser} from '../../apps/server/src/auth/yourspace-provisioning.ts';
import {AccessService} from '../../apps/server/src/access.ts';
test('first YourSpace login has no implicit everyone access; explicit Wiki grants work',async t=>{
 const db=(await openDatabase(':memory:'));t.after(async ()=>(await db.close()));
 (await db.exec(`INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga'),('legacy','legacy','Legacy','!','member');INSERT INTO groups(id,name) VALUES('g','Group');INSERT INTO resources(id,kind,owner_id,group_id) VALUES('folder','folder','admin','g');`));
 (await db.prepare('UPDATE app_state SET default_policy=? WHERE id=1').run(JSON.stringify({owner:{read:true,write:true},group:{read:true,write:false},everyone:{read:true,write:true}})));
 const user=(await transaction(db,async ()=>(await provisionYourspaceUser(db,'https://space.test','new-user',{username:'new-user',name:'New user',google:undefined})))),access=new AccessService(db);
 assert.equal(user.admin_role,'member');assert.equal((await db.prepare('SELECT COUNT(*) n FROM memberships WHERE user_id=?').get(user.id)).n,0);
 for(const action of ['read','write','export'] as const)assert.equal((await access.allows(user.id,'folder',action)),false);
 assert.equal((await access.allows('legacy','folder','read')),true);
 (await db.prepare('INSERT INTO memberships VALUES(?,?)').run(user.id,'g'));assert.equal((await access.allows(user.id,'folder','read')),true);assert.equal((await access.allows(user.id,'folder','write')),false);
 (await db.prepare('DELETE FROM memberships WHERE user_id=?').run(user.id));
 (await db.prepare('UPDATE resources SET user_policies=? WHERE id=?').run(JSON.stringify({[user.id]:{read:true,write:true}}),'folder'));assert.equal((await access.allows(user.id,'folder','write')),true);
 const repeated=(await transaction(db,async ()=>(await provisionYourspaceUser(db,'https://space.test','new-user',{username:'different',google:undefined}))));assert.equal(repeated.id,user.id);assert.equal((await db.prepare('SELECT COUNT(*) n FROM yourspace_registrations').get()).n,1);
});
