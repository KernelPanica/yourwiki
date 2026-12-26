import {DEFAULT_SESSION_LIFETIME} from './session-policy.ts';
import {sessionDeviceLabel} from '@yourworkspace/service/session-device';
import {createHash} from 'node:crypto';
import type { Database } from '../database.ts';
import {sessionType,sessionStore} from './installed-session-store.ts';
import type {SessionRecord} from './session-stores/types.ts';

import {issueSession, isCapability, tokenHash, validCsrf, type SessionIdentity} from './session-credentials.ts';
export {csrfForToken, tokenHash, validCsrf, type SessionIdentity} from './session-credentials.ts';

export const sessionHeartbeatId=(hash:string)=>createHash('sha256').update('yourwiki:heartbeat:'+hash).digest('base64url');

export async function createSession(db: Database, userId: string, now = Date.now(), lifetime = DEFAULT_SESSION_LIFETIME, userAgent?:string) {
  const user = (await db.prepare('SELECT auth_version FROM users WHERE id=? AND active=1').get(userId)) as { auth_version: number } | undefined;
  if (!user) throw new Error('An active account is required');
  const {record, credentials} = issueSession(userId, user.auth_version, now, lifetime);
  (await sessionStore.put(record));
  const fence=sessionStore.fence(record);
  (await db.prepare('INSERT INTO sessions(token_hash,csrf_hash,user_id,auth_version,expires_at,device_label,signed_in_at) VALUES(?,?,?,?,?,?,?)')
    .run(fence.token_hash, fence.csrf_hash, userId, user.auth_version, record.expires_at, sessionDeviceLabel(userAgent), now));
  return credentials;
}

export async function authenticateSession(db: Database, token: string, now = Date.now()): Promise<SessionIdentity | null> {
  if (!isCapability(token)) return null;
  return (await authenticateSessionHash(db,tokenHash(token),now));
}

export async function authenticateSessionHash(db:Database,hash:string,now=Date.now()):Promise<SessionIdentity|null> {
  const row = (await db.prepare(`SELECT u.id AS "userId",u.username,u.display_name AS "displayName",
    u.admin_role AS "adminRole",s.csrf_hash AS "csrfHash",s.token_hash AS "tokenHash",s.expires_at AS "expiresAt",s.auth_version AS "authVersion"
    FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.expires_at>? AND u.active=1 AND u.auth_version=s.auth_version`).get(hash, now));
  if (!row) return null;
  const value = row as SessionIdentity & {authVersion:number};
  const record=await sessionStore.read({token_hash:value.tokenHash,csrf_hash:value.csrfHash,user_id:value.userId,auth_version:value.authVersion,expires_at:value.expiresAt});
  return record?{...value,csrfHash:record.csrf_hash}:null;
}

export async function revokeSession(db: Database, token: string): Promise<void> {
  if (isCapability(token)) (await revokeSessionHash(db,tokenHash(token)));
}

export async function sessionRecordIsLive(record:SessionRecord):Promise<boolean> { return (await sessionStore.read(record))!==null; }
export async function revokeSessionHash(db:Database,hash:string):Promise<void> {
  (await sessionStore.remove(hash));
  (await db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash));
}

export async function validateSessionConfiguration(): Promise<void> {
  (await sessionStore.configure());
  const installed: string = sessionType;
  const selected=process.env.YOURWIKI_SESSION_TYPE;
  if(selected && selected!==installed && !(selected==='sqlite' && installed==='integrated'))throw new Error('Session type differs from the installed image');
  if(installed==='integrated' && (process.env.YOURWIKI_SESSION_URL || process.env.YOURWIKI_SESSION_URL_FILE))throw new Error('Integrated sessions do not accept Redis connection settings');
}

/** CSRF-only cancellation proof; Redis owns the proof index in Redis installations. */
export async function authenticateCsrfProof(db:Database,csrf:string,now=Date.now()):Promise<SessionIdentity|null> {
  if(!isCapability(csrf))return null;
  const proof=tokenHash(csrf);
  const hash=String(sessionType)==='redis'?await sessionStore.csrfSession(proof):((await db.prepare('SELECT token_hash FROM sessions WHERE csrf_hash=?').get(proof)) as {token_hash:string}|undefined)?.token_hash;
  if(!hash)return null;
  const actor=(await authenticateSessionHash(db,hash,now));
  return actor&&validCsrf(actor,csrf)?actor:null;
}

/** Retire non-authenticating references after authoritative expiry/loss, never on a store error. */
export async function pruneSessionReferences(db:Database,hashes:string[],now=Date.now()):Promise<void> {
  if(String(sessionType)!=='redis')return;
  for(const hash of new Set(hashes))if(!(await authenticateSessionHash(db,hash,now)))(await db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash));
}
