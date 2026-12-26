import {openWorkspaceDatabase} from '../workspace-binding.ts';
import {transaction} from '../database.ts';
import {oidcIssuer} from '../auth/yourspace-oidc.ts';
/** Offline only, under release.lock. Never infer ownership from names or email. */
export async function linkIdentity(databasePath:string,input:{issuer:string;subject:string;userId:string}){
 if(typeof input.issuer!=='string'||oidcIssuer(input.issuer)!==input.issuer||typeof input.subject!=='string'||!input.subject||input.subject.length>255||/[\x00-\x20\x7f]/.test(input.subject)||typeof input.userId!=='string'||!input.userId)throw Error('INVALID_ARGUMENTS');
 const db=(await openWorkspaceDatabase(databasePath));
 try{return (await transaction(db,async ()=>{
  const user=(await db.prepare('SELECT id FROM users WHERE id=? AND active=1 AND trashed_at IS NULL AND purged_at IS NULL').get(input.userId));if(!user)throw Error('INVALID_ARGUMENTS');
  const existing=(await db.prepare('SELECT user_id FROM yourspace_identities WHERE issuer=? AND subject=?').get(input.issuer,input.subject)) as {user_id:string}|undefined;
  if(existing&&existing.user_id!==input.userId)throw Error('IDENTITY_CONFLICT');
  (await db.prepare('INSERT INTO yourspace_identities(issuer,subject,user_id) VALUES(?,?,?) ON CONFLICT(issuer,subject) DO NOTHING').run(input.issuer,input.subject,input.userId));
  (await db.prepare('DELETE FROM sessions WHERE user_id=?').run(input.userId));
  (await db.prepare('INSERT INTO administration_audit(actor_id,action,target,created_at) VALUES(?,?,?,?)').run(input.userId,'identity.link.offline',input.issuer+'#'+input.subject,Date.now()));
  return {status:'linked',userId:input.userId};
 }));}finally{(await db.close());}
}
