import {loginAttemptLimit, loginStateLimit, loginStateLifetimeMs, loginWindowMs,
  type LoginState, type LoginStates} from '../auth/login-state-contract.ts';
import {YourspaceError} from '../auth/yourspace-oidc.ts';
import type {PgPool} from './document-metadata.ts';

export class PostgresLoginStates implements LoginStates {
  private pool: PgPool;
  constructor(pool: PgPool) { this.pool = pool; }

  async reserve(input: LoginState, now: number) {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      // Serialize the global pending-state limit across replicas.
      await db.query('SELECT pg_advisory_xact_lock(7681054002)');
      await db.query('DELETE FROM yourspace_login_states WHERE expires_at<=$1',[now]);
      const {rows:[size]} = await db.query('SELECT count(*)::int AS count FROM yourspace_login_states');
      if (Number(size.count) >= loginStateLimit) throw new YourspaceError('unavailable');
      const rate = await db.query(`INSERT INTO login_attempts(key,attempts,window_start) VALUES($1,1,$2)
        ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN login_attempts.window_start>$3 THEN login_attempts.attempts+1 ELSE 1 END,
        window_start=CASE WHEN login_attempts.window_start>$3 THEN login_attempts.window_start ELSE excluded.window_start END
        WHERE login_attempts.window_start<=$3 OR login_attempts.attempts<$4`,[input.attempt,now,now-loginWindowMs,loginAttemptLimit]);
      if (!rate.rowCount) throw new YourspaceError('unavailable');
      await db.query('INSERT INTO yourspace_login_states(state_hash,browser_hash,encrypted_context,expires_at) VALUES($1,$2,$3,$4)',
        [input.stateHash,input.browserHash,input.encrypted,now+loginStateLifetimeMs]);
      await db.query('COMMIT');
    } catch (error) {
      try { await db.query('ROLLBACK'); } catch { /* Preserve original failure. */ }
      throw error;
    } finally { db.release(); }
  }

  async consume(stateHash: string, browserHash: string, now: number) {
    const db = await this.pool.connect();
    try {
      const result = await db.query('DELETE FROM yourspace_login_states WHERE state_hash=$1 AND browser_hash=$2 AND expires_at>$3 RETURNING encrypted_context',
        [stateHash,browserHash,now]);
      if (!result.rowCount) throw new YourspaceError('invalid');
      return String(result.rows[0].encrypted_context);
    } finally { db.release(); }
  }
}
