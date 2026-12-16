import {encodeJob,jobKinds,failureCode,type JobInput} from './job-contract.ts';
import {time,leaseExpiresAt,retryAvailableAt} from './sdk-queue-timing.ts';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { transaction } from './database.ts';
import type { Database } from './database.ts';

export interface ClaimedJob {
  id: string; kind: string; payload: Record<string, unknown>; token: string;
  attempts: number; reclaimed: boolean;
}
type JobRow = { id: string; kind: string; payload: string; state: string; lease_token: string; attempts: number; max_attempts: number; error_code: string | null };
export class JobQueue {
  private db: Database;
  constructor(db: Database) { this.db = db; }

  enqueue(input: JobInput, now = Date.now()): string {
    time(now);
    const {max,encoded}=encodeJob(input);
    // Existing dedupe receipts are immutable. Recheck a missing key inside the
    // transaction so concurrent enqueues still converge on one job.
    const existing = this.db.prepare('SELECT id,payload FROM jobs WHERE kind=? AND dedupe_key=?').get(input.kind, input.key) as { id: string; payload: string } | undefined;
    if (existing) {
      if (!isDeepStrictEqual(JSON.parse(existing.payload), input.payload)) throw new Error('Different payload under the same job key');
      return existing.id;
    }
    return transaction(this.db, () => {
      const previous = this.db.prepare('SELECT id,payload FROM jobs WHERE kind=? AND dedupe_key=?').get(input.kind, input.key) as { id: string; payload: string } | undefined;
      if (previous) {
        if (!isDeepStrictEqual(JSON.parse(previous.payload), input.payload)) throw new Error('Different payload under the same job key');
        return previous.id;
      }
      const id = randomUUID();
      this.db.prepare('INSERT INTO jobs(id,kind,dedupe_key,payload,available_at,max_attempts,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(id, input.kind, input.key, encoded, now, max, now);
      return id;
    });
  }

  /** Advisory read only: claim rechecks eligibility under the write lock.
   * Exhausted rows count as work so claim still retires them on time. */
  hasPending(now = Date.now(), kind?: string | readonly string[]): boolean {
    time(now);
    const args = jobKinds(kind);
    const filter = kind === undefined ? '' : ' AND kind IN (' + args.map(() => '?').join(',') + ')';
    const activeIndex = args.length === 1 ? 'jobs_active_kind_order' : 'jobs_active_order';
    return !!this.db.prepare(`SELECT 1 FROM jobs INDEXED BY ${activeIndex} WHERE state IN ('queued','running')
      AND ((state='queued' AND (available_at<=? OR attempts>=max_attempts)) OR (state='running' AND lease_until<=?))${filter} LIMIT 1`).get(now, now, ...args);
  }

  claim(now = Date.now(), leaseMs = 30_000, kind?: string | readonly string[]): ClaimedJob | null {
    const expires=leaseExpiresAt(now,leaseMs);
    const args=jobKinds(kind);
    const filter = kind === undefined ? '' : ' AND kind IN (' + args.map(() => '?').join(',') + ')';
    // Explicit active-only indexes avoid history scans even with stale planner statistics.
    const activeIndex = args.length === 1 ? 'jobs_active_kind_order' : 'jobs_active_order';
    if (!this.db.inTransaction && !this.hasPending(now, kind)) return null;
    return transaction(this.db, () => {
      this.db.prepare(`UPDATE jobs INDEXED BY ${activeIndex} SET state='failed',lease_token=NULL,lease_until=NULL,error_code='RETRY_EXHAUSTED'
        WHERE state IN ('queued','running') AND attempts>=max_attempts AND (state='queued' OR (state='running' AND lease_until<=?))${filter}`).run(now, ...args);
      const row = this.db.prepare(`SELECT * FROM jobs INDEXED BY ${activeIndex} WHERE state IN ('queued','running') AND attempts<max_attempts
        AND ((state='queued' AND available_at<=?) OR (state='running' AND lease_until<=?))${filter}
        ORDER BY created_at,id LIMIT 1`).get(now, now, ...args) as JobRow | undefined;
      if (!row) return null;
      const token = randomUUID();
      this.db.prepare("UPDATE jobs SET state='running',lease_token=?,lease_until=?,attempts=attempts+1 WHERE id=?")
        .run(token, expires, row.id);
      return { id: row.id, kind: row.kind, payload: JSON.parse(row.payload), token, attempts: row.attempts + 1, reclaimed: row.state === 'running' };
    });
  }

  owns(claim: Pick<ClaimedJob, 'id' | 'token'>, now = Date.now()): boolean {
    time(now);
    return !!this.db.prepare("SELECT id FROM jobs WHERE id=? AND state='running' AND lease_token=? AND lease_until>?").get(claim.id, claim.token, now);
  }

  renew(claim: ClaimedJob, now = Date.now(), leaseMs = 30_000): boolean {
    const expires=leaseExpiresAt(now,leaseMs);
    return this.db.prepare("UPDATE jobs SET lease_until=? WHERE id=? AND state='running' AND lease_token=? AND lease_until>?")
      .run(expires, claim.id, claim.token, now).changes === 1;
  }

  complete(claim: ClaimedJob, now = Date.now()): boolean {
    time(now);
    return this.db.prepare("UPDATE jobs SET state='succeeded',lease_token=NULL,lease_until=NULL,error_code=NULL WHERE id=? AND state='running' AND lease_token=? AND lease_until>?")
      .run(claim.id, claim.token, now).changes === 1;
  }

  fail(claim: ClaimedJob, code: string, now = Date.now(), retryDelay = 60_000): boolean {
    failureCode(code);const available=retryAvailableAt(now,retryDelay);
    return this.db.prepare(`UPDATE jobs SET state=CASE WHEN attempts<max_attempts THEN 'queued' ELSE 'failed' END,
      lease_token=NULL,lease_until=NULL,error_code=?,available_at=?
      WHERE id=? AND state='running' AND lease_token=? AND lease_until>?`).run(code, available, claim.id, claim.token, now).changes === 1;
  }

  reject(claim: ClaimedJob, code: string, now = Date.now()): boolean {
    time(now);
    failureCode(code);
    return this.db.prepare(`UPDATE jobs SET state='failed',lease_token=NULL,lease_until=NULL,error_code=?
      WHERE id=? AND state='running' AND lease_token=? AND lease_until>?`).run(code, claim.id, claim.token, now).changes === 1;
  }

  status(id: string): (Omit<JobRow, 'payload'> & { payload: Record<string, unknown> }) | null {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id) as JobRow | undefined;
    return row ? { ...row, payload: JSON.parse(row.payload) } : null;
  }
}
