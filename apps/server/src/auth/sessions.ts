import {sessionDeviceLabel} from './session-device.ts';
import {createHash} from 'node:crypto';
import type { Database } from '../database.ts';
import {sessionType,sessionStore} from './installed-session-store.ts';
import type {SessionRecord} from './session-stores/types.ts';

import {issueSession, isCapability, tokenHash, validCsrf, type SessionIdentity} from './session-credentials.ts';
export {csrfForToken, tokenHash, validCsrf, type SessionIdentity} from './session-credentials.ts';

export const sessionHeartbeatId=(hash:string)=>createHash('sha256').update('yourwiki:heartbeat:'+hash).digest('base64url');

export function createSession(db: Database, userId: string, now = Date.now(), lifetime = 24 * 3600_000, userAgent?:string) {
  const user = db.prepare('SELECT auth_version FROM users WHERE id=? AND active=1').get(userId) as { auth_version: number } | undefined;
  if (!user) throw new Error('An active account is required');
  const {record, credentials} = issueSession(userId, user.auth_version, now, lifetime);
  sessionStore.put(record);
  const fence=sessionStore.fence(record);
  db.prepare('INSERT INTO sessions(token_hash,csrf_hash,user_id,auth_version,expires_at,device_label,signed_in_at) VALUES(?,?,?,?,?,?,?)')
    .run(fence.token_hash, fence.csrf_hash, userId, user.auth_version, record.expires_at, sessionDeviceLabel(userAgent), now);
  return credentials;
}

export function authenticateSession(db: Database, token: string, now = Date.now()): SessionIdentity | null {
  if (!isCapability(token)) return null;
  return authenticateSessionHash(db,tokenHash(token),now);
}

export function authenticateSessionHash(db:Database,hash:string,now=Date.now()):SessionIdentity|null {
  const row = db.prepare(`SELECT u.id AS userId,u.username,u.display_name AS displayName,
    u.admin_role AS adminRole,s.csrf_hash AS csrfHash,s.token_hash AS tokenHash,s.expires_at AS expiresAt,s.auth_version AS authVersion
    FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.expires_at>? AND u.active=1 AND u.auth_version=s.auth_version`).get(hash, now);
  if (!row) return null;
  const value = row as SessionIdentity & {authVersion:number};
  const record=sessionStore.read({token_hash:value.tokenHash,csrf_hash:value.csrfHash,user_id:value.userId,auth_version:value.authVersion,expires_at:value.expiresAt});
  return record?{...value,csrfHash:record.csrf_hash}:null;
}

export function revokeSession(db: Database, token: string): void {
  if (isCapability(token)) revokeSessionHash(db,tokenHash(token));
}

export function sessionRecordIsLive(record:SessionRecord):boolean { return sessionStore.read(record)!==null; }
export function revokeSessionHash(db:Database,hash:string):void {
  sessionStore.remove(hash);
  db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash);
}

export function validateSessionConfiguration(): void {
  sessionStore.configure();
  const installed: string = sessionType;
  const selected=process.env.YOURWIKI_SESSION_TYPE;
  if(selected && selected!==installed && !(selected==='sqlite' && installed==='integrated'))throw new Error('Session type differs from the installed image');
  if(installed==='integrated' && (process.env.YOURWIKI_SESSION_URL || process.env.YOURWIKI_SESSION_URL_FILE))throw new Error('Integrated sessions do not accept Redis connection settings');
}

/** CSRF-only cancellation proof; Redis owns the proof index in Redis installations. */
export function authenticateCsrfProof(db:Database,csrf:string,now=Date.now()):SessionIdentity|null {
  if(!isCapability(csrf))return null;
  const proof=tokenHash(csrf);
  const hash=String(sessionType)==='redis'?sessionStore.csrfSession(proof):(db.prepare('SELECT token_hash FROM sessions WHERE csrf_hash=?').get(proof) as {token_hash:string}|undefined)?.token_hash;
  if(!hash)return null;
  const actor=authenticateSessionHash(db,hash,now);
  return actor&&validCsrf(actor,csrf)?actor:null;
}

/** Retire non-authenticating references after authoritative expiry/loss, never on a store error. */
export function pruneSessionReferences(db:Database,hashes:string[],now=Date.now()):void {
  if(String(sessionType)!=='redis')return;
  for(const hash of new Set(hashes))if(!authenticateSessionHash(db,hash,now))db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash);
}
