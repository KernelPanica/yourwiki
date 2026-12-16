import { PostgresTransport, type PostgresResult } from "./sdk-postgres-transport.ts";
export type { PostgresResult } from "./sdk-postgres-transport.ts";
import {createRequire} from "node:module";
import {translateProductSql} from "./runtime-sql.ts";

// A pinned worker connection preserves synchronous product transactions on PostgreSQL.
// Failed statements are never retried by the transport.


export interface PostgresOptions {
  driverModule?: string;
}
export class PostgresDatabase {
  readonly dialect = "postgres";
  private readonly transport: PostgresTransport;
  private depth = 0;
  private pin: string | undefined;
  private closed = false;
  private queryOnly = false;
  private busyTimeout = 5000;
  readonly name = "postgres";
  get open() { return !this.closed; }
  constructor(
    url: string,
    options: PostgresOptions = {},
  ) {
    this.transport = new PostgresTransport({url,module:options.driverModule ?? createRequire(new URL("../../../../tools/postgres/package.json", import.meta.url)).resolve("pg"),numericOids:[20,1700],connectionOptions:"-c lock_timeout=5000 -c search_path=public,pg_catalog"});
    try {
      this.query("SELECT 1");
    } catch (error) {
      void this.close();
      throw error;
    }
  }
  query(text: string, values: unknown[] = [], options: {timeoutMs?:number} = {}): PostgresResult {
    try { return this.transport.query(text,values,options.timeoutMs,this.depth ? this.pin : undefined,this.depth>0); }
    catch(error) {
      if(error instanceof Error && "code" in error) {
        const postgresCode=error.code;
        Object.assign(error,{postgresCode,code:["55P03","40P01","40001"].includes(String(postgresCode)) ? "SQLITE_BUSY" : postgresCode});
      }
      throw error;
    }
  }
  exec(sql: string) {
    if (this.queryOnly) throw new Error("Read transaction cannot write");
    if (/^\s*BEGIN\s*;?\s*$/i.test(sql)) {
      if (this.depth) throw new Error('Transaction already open');
      const result = this.query(sql); this.pin = result.connection; this.depth = 1;
    } else if (/^\s*(?:COMMIT|ROLLBACK)\s*;?\s*$/i.test(sql)) {
      try { this.query(sql); } finally { this.depth = 0; this.pin = undefined; }
    } else this.query(sql);
    return this;
  }
  prepare(sql: string) {
    const query = translateProductSql(sql),
      execute = this.query.bind(this), isReadOnly = () => this.queryOnly;
    let raw = false,
      pluck = false;
    const run = (args: unknown[]) => {
      if (this.queryOnly && !/^\s*(?:SELECT|WITH)\b/i.test(sql)) throw new Error("Read transaction cannot write");
      return execute(query, args.length === 1 && Array.isArray(args[0]) ? args[0] : args);
    };
    const rows = (args: unknown[]) => {
      const result = run(args);
      return result.rows.map((values) => {
        const row = values.map(value => typeof value === "boolean" ? Number(value) : value);
        return pluck ? row[0] : raw ? row : Object.fromEntries(result.fields.map((field, i) => [field, row[i]]));
      });
    };
    const statement = {
      run(...args: unknown[]) {
        if (isReadOnly()) throw new Error("Read transaction cannot write");
        const original = /^\s*INSERT\s+INTO\s+history_entries\b/i.test(query) && !/\bRETURNING\b/i.test(query);
        const result = original ? execute(query.replace(/;\s*$/, "") + " RETURNING rowid", args.length === 1 && Array.isArray(args[0]) ? args[0] : args) : run(args);
        return { changes: result.changes, lastInsertRowid: result.rows[0]?.[0] ?? 0 };
      },
      all(...args: unknown[]) {
        return rows(args);
      },
      *iterate(...args: unknown[]) { yield* rows(args); },
      get(...args: unknown[]) {
        return rows(args)[0];
      },
      raw(value = true) {
        raw = value;
        return statement;
      },
      pluck(value = true) {
        pluck = value;
        return statement;
      },
    };
    return statement;
  }
  // A local guard plus BEGIN ... READ ONLY avoids changing session defaults
  // on both sides of every read, including when a connection is replaced.
  readSnapshot<T>(action:()=>T):T {
    const previous=this.queryOnly;
    this.queryOnly=true;
    try { return this.transaction(action)(); }
    finally { this.queryOnly=previous; }
  }
  transaction<T, A extends unknown[]>(callback: (...args: A) => T, advisoryLock = 7681054001) {
    const run = (...args: A): T => {
      const level = this.depth,
        savepoint = "yourwiki_" + level;
      if (Object.prototype.toString.call(callback) === "[object AsyncFunction]") throw new Error("Transactions must be synchronous");
      const begin = this.query(level ? "SAVEPOINT " + savepoint : this.queryOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
      if (!level) this.pin = begin.connection;
      this.depth = level + 1;
      try {
        if (!level && !this.queryOnly) this.query("SELECT pg_advisory_xact_lock($1::bigint)", [advisoryLock]);
        const result = callback(...args);
        if (result && typeof (result as { then?: unknown }).then === "function")
          throw new Error("Synchronous transaction cannot return a promise");
        this.query(level ? "RELEASE SAVEPOINT " + savepoint : "COMMIT");
        return result;
      } catch (error) {
        // A failed rollback must not hide an ambiguous COMMIT or the original failure.
        try {
          this.query(level ? "ROLLBACK TO SAVEPOINT " + savepoint : "ROLLBACK");
        } catch {}
        throw error;
      } finally {
        this.depth = level;
        if (!level) this.pin = undefined;
      }
    };
    run.deferred = run.immediate = run.exclusive = run;
    return run;
  }
  pragma(sql: string, options?: {simple?: boolean}): any {
    const match = /^\s*(\w+)\s*(?:=\s*(.+))?\s*$/.exec(sql);
    if (!match) throw new Error("Unsupported PostgreSQL pragma: " + sql);
    const [, name, value] = match;
    if (name === 'busy_timeout') {
      if (value !== undefined) {
        const timeout = Number(value); if (!Number.isSafeInteger(timeout) || timeout < 0) throw new Error('Invalid lock timeout');
        this.query("SELECT set_config('lock_timeout',$1,false)", [timeout + 'ms']); this.busyTimeout = timeout;
      }
      return options?.simple ? this.busyTimeout : [{timeout:this.busyTimeout}];
    }
    if (name === 'query_only') { if (value !== undefined) { const enabled = /^(?:ON|1|true)$/i.test(value); if (!this.depth) this.query("SELECT set_config('default_transaction_read_only',$1,false)", [enabled ? 'on' : 'off']); this.queryOnly = enabled; } return options?.simple ? Number(this.queryOnly) : [{query_only:Number(this.queryOnly)}]; }
    throw new Error("SQLite pragma is unavailable for PostgreSQL: " + name);
  }
  function(name: string, _options: unknown, _callback: unknown) {
    if (name !== 'yourwiki_title_matches') throw new Error('Unsupported PostgreSQL callback: ' + name);
    return this;
  }
  get inTransaction() {
    return this.depth > 0;
  }
  close() {
    this.closed = true;
    return this.transport.close();
  }
}
