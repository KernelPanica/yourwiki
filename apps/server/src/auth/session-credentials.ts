import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface SessionIdentity {
  userId: string; username: string; displayName: string;
  adminRole: 'member' | 'simple' | 'giga';
  csrfHash: string; tokenHash: string; expiresAt: number;
}
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const capability = () => randomBytes(32).toString('base64url');
export const csrfForToken = (token: string) => createHash('sha256').update('yourwiki:csrf:' + token).digest('base64url');
export const isCapability = (value: string) => /^[A-Za-z0-9_-]{43}$/.test(value);

export function issueSession(userId: string, version: number, now: number, lifetime: number) {
  const expiresAt = now + lifetime;
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(expiresAt) || !Number.isSafeInteger(lifetime) || lifetime < 1 || !Number.isFinite(new Date(expiresAt).getTime())) throw new Error('Invalid session lifetime');
  const token = capability();
  const csrf = csrfForToken(token);
  const record = {token_hash:tokenHash(token), csrf_hash:tokenHash(csrf), user_id:userId, auth_version:version, expires_at:expiresAt};
  return {record, credentials:{token, csrf, expiresAt, maxAge:Math.floor(lifetime / 1000)}};
}

export function validCsrf(session: SessionIdentity, csrf: string): boolean {
  if (!isCapability(csrf)) return false;
  const expected = Buffer.from(session.csrfHash, 'hex');
  const actual = Buffer.from(tokenHash(csrf), 'hex');
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

