import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/database.ts';
import {Administration} from '../src/administration/service.ts';
import {AccessService} from '../src/access.ts';

async function fixture(t:{after:(fn:()=>void)=>void}){
 const db=(await openDatabase(':memory:'));t.after(async ()=>(await db.close()));
 (await db.exec(`INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga'),('simple','simple','Simple','!','simple'),('member','member','Member','!','member'),('gone','gone','Gone','!','member'); INSERT INTO groups(id,name) VALUES('g','Group'),('other','Other'); INSERT INTO resources(id,kind,owner_id,group_id,inherit_permissions,policy) VALUES('folder','folder','admin','g',0,'{"owner":{"read":true,"write":true},"group":{"read":true,"write":true},"everyone":{"read":false,"write":false}}');`));
 const service=new Administration(db),access=new AccessService(db);
 const user=async ()=>(await db.prepare('SELECT display_name,admin_role,active,auth_version FROM users WHERE id=?').get('member')) as {display_name:string;admin_role:string;active:number;auth_version:number};
 const memberships=async ()=>(await db.prepare('SELECT user_id,group_id FROM memberships ORDER BY user_id,group_id').all());
 return {db,service,access,user,memberships};
}
const code=(expected:string)=>(error:unknown)=>error instanceof Error&&'code' in error&&error.code===expected;
const membershipRevision=async (service:Administration,userId='member')=>((await service.overview('admin')).users as {id:string;membershipRevision:string}[]).find(u=>u.id===userId)!.membershipRevision;

(test('stale user membership revision cannot overwrite newer group editor changes',async t=>{
 const {db,service,user,memberships}=(await fixture(t)),opened=(await user()),baseMembershipRevision=(await membershipRevision(service));
 const group=(await service.memberGroup('admin','g'));(await service.saveGroupMembers('admin','g',{baseRevision:group.revision,members:['member']}));
 const updatedMemberships=(await memberships()),auditCount=((await db.prepare('SELECT count(*) AS n FROM administration_audit').get()) as {n:number}).n;
 assert.equal((await user()).auth_version,opened.auth_version);
 assert.notEqual((await membershipRevision(service)),baseMembershipRevision);
 await assert.rejects((service.updateUser('admin','member',{baseRevision:opened.auth_version,baseMembershipRevision,displayName:'Stale',groups:[]})),code('CONFLICT'));
 assert.deepEqual((await user()),opened);assert.deepEqual((await memberships()),updatedMemberships);
 assert.equal(((await db.prepare('SELECT count(*) AS n FROM administration_audit').get()) as {n:number}).n,auditCount);
}));

(test('combined user group update requires its own membership revision',async t=>{
 const {service}=(await fixture(t));
 await assert.rejects((service.updateUser('admin','member',{baseRevision:1,groups:['g']})),code('INVALID_REQUEST'));
 // Profile-only updates retain their existing revision contract.
 await service.updateUser('admin','member',{baseRevision:1,displayName:'Renamed'});
}));

(test('user update assigns actual memberships and immediately changes read/write access',async t=>{
 const {service,access,user,memberships}=(await fixture(t));
 assert.equal((await access.allows('member','folder','read')),false);assert.equal((await access.allows('member','folder','write')),false);
 await service.updateUser('admin','member',{baseRevision:1,baseMembershipRevision:(await membershipRevision(service)),displayName:'Renamed',groups:['g']});
 assert.deepEqual((await memberships()),[{user_id:'member',group_id:'g'}]);
 assert.equal((await access.allows('member','folder','read')),true);assert.equal((await access.allows('member','folder','write')),true);
 assert.equal((await user()).display_name,'Renamed');
 await service.updateUser('admin','member',{baseRevision:(await user()).auth_version,baseMembershipRevision:(await membershipRevision(service)),groups:[]});
 assert.equal((await access.allows('member','folder','read')),false);assert.equal((await access.allows('member','folder','write')),false);
}));

(test('invalid or unauthorized combined updates roll back user, memberships and audit',async t=>{
 const {db,service,user,memberships}=(await fixture(t));(await db.exec("INSERT INTO memberships VALUES('member','other')"));
 const before=(await user()),originalMemberships=(await memberships());
 for(const groups of [['missing'],['g','g'],null]){
  await assert.rejects((service.updateUser('admin','member',{baseRevision:1,baseMembershipRevision:(await membershipRevision(service)),displayName:'Wrong',groups})),code('INVALID_REQUEST'));
  assert.deepEqual((await user()),before);assert.deepEqual((await memberships()),originalMemberships);
 }
 await assert.rejects((service.updateUser('simple','admin',{baseRevision:1,baseMembershipRevision:(await membershipRevision(service)),displayName:'Wrong',groups:['g']})),code('ACCESS_DENIED'));
 await assert.rejects((service.updateUser('member','member',{baseRevision:1,baseMembershipRevision:(await membershipRevision(service)),groups:['g']})),code('ACCESS_DENIED'));
 // Membership succeeds first; a later invalid display name must roll it back too.
 await assert.rejects((service.updateUser('admin','member',{baseRevision:1,baseMembershipRevision:(await membershipRevision(service)),displayName:'',groups:['g']})),code('INVALID_REQUEST'));
 assert.deepEqual((await user()),before);assert.deepEqual((await memberships()),originalMemberships);
 assert.equal(((await db.prepare('SELECT count(*) AS n FROM administration_audit').get()) as {n:number}).n,0);
}));

(test('combined membership changes run before self-deactivation or role changes',async t=>{
 const {db,service}=(await fixture(t));(await db.exec("UPDATE users SET admin_role='giga' WHERE id='simple'"));
 await service.updateUser('admin','admin',{baseRevision:1,baseMembershipRevision:(await membershipRevision(service,'admin')),adminRole:'member',active:false,groups:['g']});
 assert.deepEqual((await db.prepare('SELECT group_id FROM memberships WHERE user_id=?').all('admin')),[{group_id:'g'}]);
}));

(test('group editor hides and preserves existing trashed and purged members',async t=>{
 const {db,service,access}=(await fixture(t));
 (await db.exec("INSERT INTO memberships VALUES('gone','g'); UPDATE users SET active=0,trashed_at=1 WHERE id='gone'"));
 const detail=(await service.memberGroup('admin','g'));
 assert.deepEqual(detail.members,[]);assert.equal((detail.users as {id:string}[]).some(u=>u.id==='gone'),false);
 const saved=(await service.saveGroupMembers('admin','g',{baseRevision:detail.revision,members:['member']}));
 assert.deepEqual(saved.members,['member']);
 assert.deepEqual((await db.prepare('SELECT user_id FROM memberships WHERE group_id=? ORDER BY user_id').all('g')),[{user_id:'gone'},{user_id:'member'}]);
 assert.equal((await access.allows('member','folder','write')),true);assert.equal((await access.allows('gone','folder','read')),false);
 await assert.rejects(async ()=>(await service.saveGroupMembers('admin','g',{baseRevision:saved.revision,members:['gone','member']})),code('INVALID_REQUEST'));
 (await db.exec("UPDATE users SET purged_at=2 WHERE id='gone'"));
 const purged=(await service.memberGroup('admin','g'));
 assert.deepEqual((await service.saveGroupMembers('admin','g',{baseRevision:purged.revision,members:[]})).members,[]);
 assert.equal(((await db.prepare("SELECT count(*) AS n FROM memberships WHERE user_id='gone'").get()) as {n:number}).n,1);
}));

(test('group revisions include hidden memberships and reject newly added trashed users',async t=>{
 const {db,service}=(await fixture(t));(await db.exec("UPDATE users SET active=0,trashed_at=1 WHERE id='gone'"));
 const detail=(await service.memberGroup('admin','g'));
 await assert.rejects(async ()=>(await service.saveGroupMembers('admin','g',{baseRevision:detail.revision,members:['gone']})),code('INVALID_REQUEST'));
 (await db.exec("INSERT INTO memberships VALUES('gone','g')"));
 assert.notEqual((await service.memberGroup('admin','g')).revision,detail.revision);
 await assert.rejects(async ()=>(await service.saveGroupMembers('admin','g',{baseRevision:detail.revision,members:['member']})),code('CONFLICT'));
}));
