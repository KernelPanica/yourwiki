import {repositorySql} from '../repository-sql.ts';
import {randomUUID} from 'node:crypto';
import type {Database} from '../database.ts';
import {YourspaceError,type CentralProfile} from './yourspace-oidc.ts';
/** Run inside the login transaction. Identity keys, never matching names/emails, choose accounts. */
export async function provisionYourspaceUser(db:Database,issuer:string,subject:string,profile:CentralProfile){
 let user=(await db.prepare('SELECT u.id,u.admin_role,u.active,u.trashed_at,u.purged_at FROM yourspace_identities i JOIN users u ON u.id=i.user_id WHERE i.issuer=? AND i.subject=?').get(issuer,subject)) as {id:string;admin_role:string;active:number;trashed_at:number|null;purged_at:number|null}|undefined;
 if(user&&(!user.active||user.trashed_at!==null||user.purged_at!==null))throw new YourspaceError('unlinked');
 if(!user){
  const id=randomUUID(),preferred=profile.username?.trim();
  let username=preferred&&preferred.length<=150&&!/[\x00-\x20\x7f]/.test(preferred)?preferred:'space-'+id;
  if((await db.prepare(repositorySql(db,'SELECT 1 FROM users WHERE username=? COLLATE NOCASE',"SELECT 1 FROM users WHERE lower(username)=lower(?)  ")).get(username)))username='space-'+id;
  const name=profile.name?.trim().replace(/[\x00-\x1f\x7f]/g,'').slice(0,200)||username;
  (await db.prepare("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES(?,?,?,'!','member')").run(id,username,name));
  (await db.prepare('INSERT INTO yourspace_identities VALUES(?,?,?)').run(issuer,subject,id));
  (await db.prepare('INSERT INTO yourspace_registrations VALUES(?,?)').run(id,Date.now()));
  (await db.prepare("INSERT INTO administration_audit(actor_id,action,target,created_at) VALUES(?,'user.register.yourspace',?,?)").run(id,id,Date.now()));
  user={id,admin_role:'member',active:1,trashed_at:null,purged_at:null};
 }
 (await syncYourspaceGoogle(db,issuer,subject,user.id,profile.google));
 return user;
}
/** Absence of the scope on an older provider is distinct from an explicit unlink. */
export async function syncYourspaceGoogle(db:Database,issuer:string,subject:string,userId:string,google:CentralProfile['google']){
 if(google===undefined)return;
 const old=(await db.prepare('SELECT subject,email,active FROM provider_google_identities WHERE user_id=?').get(userId)) as {subject:string;email:string;active:number}|undefined;
 const managed=(await db.prepare('SELECT google_subject FROM yourspace_google_bindings WHERE issuer=? AND subject=? AND user_id=?').get(issuer,subject,userId)) as {google_subject:string}|undefined;
 if(google===null){
  if(managed){if(old?.active&&old.subject===managed.google_subject){(await db.prepare('UPDATE provider_google_identities SET active=0,revision=revision+1 WHERE user_id=?').run(userId));(await db.exec('UPDATE app_state SET acl_epoch=acl_epoch+1 WHERE id=1'));}(await db.prepare('DELETE FROM yourspace_google_bindings WHERE user_id=?').run(userId));}
  return;
 }
 if((await db.prepare('SELECT 1 FROM provider_google_identities WHERE active=1 AND (subject=? OR email=?) AND user_id!=?').get(google.subject,google.email,userId)))throw new YourspaceError('identity_conflict');
 if(!old||!old.active||old.subject!==google.subject||old.email!==google.email){
  (await db.prepare('INSERT INTO provider_google_identities(user_id,subject,email,verified_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET subject=excluded.subject,email=excluded.email,verified_at=excluded.verified_at,active=1,revision=revision+1').run(userId,google.subject,google.email,Date.now()));
  (await db.exec('UPDATE app_state SET acl_epoch=acl_epoch+1 WHERE id=1'));
 }
 if(managed?.google_subject!==google.subject)(await db.prepare('INSERT INTO yourspace_google_bindings(issuer,subject,user_id,google_subject) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET issuer=excluded.issuer,subject=excluded.subject,google_subject=excluded.google_subject').run(issuer,subject,userId,google.subject));
}
