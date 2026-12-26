import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/database.ts';
import {Administration} from '../src/administration/service.ts';
(test('dashboard retains order and duplicates, hides missing and revoked targets across reads',async ()=>{
 const db=(await openDatabase(':memory:'));try{
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash) VALUES('reader','reader','Reader','!');INSERT INTO groups(id,name) VALUES('team','Team');INSERT INTO memberships VALUES('reader','team');INSERT INTO resources(id,kind,owner_id,group_id) VALUES('visible','folder','reader','team'),('hidden','folder','reader','team');INSERT INTO folder_names VALUES('visible','Visible'),('hidden','Secret')"));
 (await db.prepare('UPDATE resources SET user_policies=? WHERE id=?').run(JSON.stringify({reader:{visible:false}}),'hidden'));
 const blocks=[{type:'heading',text:'Hi'},{type:'reference',resourceId:'visible'},{type:'reference',resourceId:'hidden'},{type:'reference',resourceId:'missing'},{type:'reference',resourceId:'visible'}];
 (await db.prepare('UPDATE dashboard SET blocks=? WHERE id=1').run(JSON.stringify(blocks)));
 const admin=new Administration(db),first=(await admin.readDashboard('reader'));assert.deepEqual(first.blocks,[blocks[0],{...blocks[1],title:'Visible',kind:'folder'},{...blocks[4],title:'Visible',kind:'folder'}]);
 (await db.prepare('UPDATE resources SET user_policies=? WHERE id=?').run(JSON.stringify({reader:{visible:false}}),'visible'));assert.deepEqual((await admin.readDashboard('reader')).blocks,[blocks[0]]);
 }finally{(await db.close());}
}));

(test('dashboard update can read its own saved references inside a write transaction',async ()=>{
 const db=(await openDatabase(':memory:'));try{(await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga');INSERT INTO groups(id,name) VALUES('team','Team');INSERT INTO resources(id,kind,owner_id,group_id) VALUES('folder','folder','admin','team');INSERT INTO folder_names VALUES('folder','Saved')"));const admin=new Administration(db);const result=(await admin.dashboard('admin',{baseRevision:0,blocks:[{type:'reference',resourceId:'folder'}]}));assert.equal(result.blocks[0].title,'Saved');}finally{(await db.close());}
}));
