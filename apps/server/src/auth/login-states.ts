import {transaction, type Database} from '../database.ts';
import {YourspaceError} from './yourspace-oidc.ts';
import type { PostgresDatabase } from '../postgres/runtime.ts';

import {loginAttemptLimit, loginStateLimit, loginStateLifetimeMs, loginWindowMs,
  type LoginState, type LoginStates} from './login-state-contract.ts';

export class SqliteLoginStates implements LoginStates {
  private db: Database;
  constructor(db: Database) { this.db = db; }

  async reserve(input: LoginState, now: number) {
    const reserve = async () => {
      (await this.db.prepare('DELETE FROM yourspace_login_states WHERE expires_at<=?').run(now));
      const cutoff = now - loginWindowMs;
      const rate = (await this.db.prepare('SELECT attempts,window_start FROM login_attempts WHERE key=?').get(input.attempt)) as
        {attempts:number;window_start:number} | undefined;
      if (rate && rate.window_start > cutoff && rate.attempts >= loginAttemptLimit) throw new YourspaceError('unavailable');
      const count = (await this.db.prepare('SELECT count(*) n FROM yourspace_login_states').get()) as {n:number};
      if (count.n >= loginStateLimit) throw new YourspaceError('unavailable');
      (await this.db.prepare(`INSERT INTO login_attempts VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET
        attempts=CASE WHEN login_attempts.window_start>? THEN login_attempts.attempts+1 ELSE 1 END,
        window_start=CASE WHEN login_attempts.window_start>? THEN login_attempts.window_start ELSE excluded.window_start END`).run(input.attempt,now,cutoff,cutoff));
      (await this.db.prepare('INSERT INTO yourspace_login_states(state_hash,browser_hash,encrypted_context,expires_at) VALUES(?,?,?,?)')
        .run(input.stateHash,input.browserHash,input.encrypted,now+loginStateLifetimeMs));
    };
    const postgres = this.db as unknown as PostgresDatabase;
    if (postgres.dialect === 'postgres') {
      // Only the login rate window and pending state quota need to serialize here.
      (await postgres.transaction(reserve, 7681054010).immediate());
    } else {
      (await transaction(this.db, reserve));
    }
  }

  async consume(stateHash: string, browserHash: string, now: number) {
    const row = (await this.db.prepare('DELETE FROM yourspace_login_states WHERE state_hash=? AND browser_hash=? AND expires_at>? RETURNING encrypted_context')
      .get(stateHash,browserHash,now)) as {encrypted_context:string} | undefined;
    if (!row) throw new YourspaceError('invalid');
    return row.encrypted_context;
  }
}
