import {issueSession, isCapability, tokenHash, validCsrf, type SessionIdentity} from '../auth/session-credentials.ts';
import type {SessionStore} from '../auth/session-stores/types.ts';
import type {PgConnection} from './document-metadata.ts';

export class PostgresSessions {
  private db: Pick<PgConnection, 'query'>;
  private store: SessionStore;

  constructor(db: Pick<PgConnection, 'query'>, store: SessionStore) {
    this.db = db;
    this.store = store;
  }

  async create(userId: string, now = Date.now(), lifetime = 24 * 3600_000) {
    const user = (await this.db.query('SELECT auth_version FROM users WHERE id=$1 AND active=1', [userId])).rows[0];
    if (!user) throw new Error('An active account is required');
    const {record, credentials} = issueSession(userId, Number(user.auth_version), now, lifetime);
    (await this.store.put(record));
    const fence = this.store.fence(record);
    try {
      const result = await this.db.query(`INSERT INTO sessions(token_hash,csrf_hash,user_id,auth_version,expires_at)
        SELECT $1,$2,id,auth_version,$5 FROM users WHERE id=$3 AND active=1 AND auth_version=$4`,
      [record.token_hash, fence.csrf_hash, userId, record.auth_version, record.expires_at]);
      if (result.rowCount !== 1) throw new Error('Account changed while issuing session');
    } catch (error) {
      (await this.store.remove(record.token_hash));
      throw error;
    }
    return credentials;
  }

  async authenticate(token: string, now = Date.now()) {
    return isCapability(token) ? (await this.lookup(tokenHash(token), now)) : null;
  }

  private async lookup(hash: string, now: number): Promise<SessionIdentity | null> {
    const row = (await this.db.query(`SELECT s.*,u.username,u.display_name,u.admin_role
      FROM sessions s JOIN users u ON u.id=s.user_id AND s.auth_version=u.auth_version
      WHERE s.token_hash=$1 AND u.active=1 AND s.expires_at>$2`, [hash, now])).rows[0];
    if (!row) return null;
    const record = await this.store.read({token_hash:hash, csrf_hash:String(row.csrf_hash), user_id:String(row.user_id),
      auth_version:Number(row.auth_version), expires_at:Number(row.expires_at)});
    if (!record) return null;
    return {userId:record.user_id, username:String(row.username), displayName:String(row.display_name),
      adminRole:row.admin_role as SessionIdentity['adminRole'], csrfHash:record.csrf_hash, tokenHash:hash, expiresAt:record.expires_at};
  }

  async authenticateProof(csrf: string, now = Date.now()) {
    if (!isCapability(csrf)) return null;
    const proof = tokenHash(csrf);
    const hash = await this.store.csrfSession(proof) ??
      (await this.db.query('SELECT token_hash FROM sessions WHERE csrf_hash=$1', [proof])).rows[0]?.token_hash;
    const identity = typeof hash === 'string' ? await this.lookup(hash, now) : null;
    return identity && validCsrf(identity, csrf) ? identity : null;
  }

  async revoke(token: string) {
    if (!isCapability(token)) return;
    const hash = tokenHash(token);
    await this.db.query('DELETE FROM sessions WHERE token_hash=$1', [hash]);
    (await this.store.remove(hash));
  }
}
