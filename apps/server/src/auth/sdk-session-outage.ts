export const sessionOutageGraceMs = 30_000;

interface OutageDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...values: (string | number)[]): unknown;
    run(...values: (string | number)[]): unknown;
  };
}

/** A durable first-failure deadline, scoped to one product session. */
export class SqlSessionOutages {
  private readonly db: OutageDatabase;
  constructor(db: OutageDatabase) {
    this.db = db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS sdk_session_outages (
      session_id TEXT PRIMARY KEY, deadline BIGINT NOT NULL, session_expires_at BIGINT NOT NULL
    )`);
  }

  fail(session: string, sessionExpiresAt: number): number {
    const now = Date.now();
    const deadline = now + sessionOutageGraceMs;
    this.db.prepare('DELETE FROM sdk_session_outages WHERE session_expires_at<=?').run(now);
    this.db.prepare(`INSERT INTO sdk_session_outages(session_id,deadline,session_expires_at) VALUES(?,?,?)
      ON CONFLICT(session_id) DO NOTHING`).run(session, deadline, sessionExpiresAt);
    return this.deadline(session) ?? deadline;
  }

  deadline(session: string): number | undefined {
    const row = this.db.prepare('SELECT deadline FROM sdk_session_outages WHERE session_id=?').get(session) as {deadline: number | string} | undefined;
    return row === undefined ? undefined : Number(row.deadline);
  }

  clear(session: string): void {
    this.db.prepare('DELETE FROM sdk_session_outages WHERE session_id=?').run(session);
  }
}

export class SessionIssuerUnavailable extends Error {
  readonly expiresAt: number;
  constructor(expiresAt: number) {
    super('The identity issuer is temporarily unavailable');
    this.expiresAt = expiresAt;
  }
}
