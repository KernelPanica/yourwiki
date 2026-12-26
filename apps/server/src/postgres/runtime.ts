import {AsyncLocalStorage} from 'node:async_hooks';
import { PostgresTransport, type PostgresResult } from "@yourworkspace/postgres/async-transport";
export type { PostgresResult } from "@yourworkspace/postgres/async-transport";
import {createRequire} from "node:module";
import {bindPostgresParameters} from "./runtime-sql.ts";

// Native pooled PostgreSQL transactions keep connection ownership in async-local scope.
// Failed statements are never retried by the transport.


export interface PostgresOptions {
  driverModule?: string;
}
export class PostgresDatabase {
  readonly dialect = "postgres";
  private readonly transport: PostgresTransport;
  private readonly scope=new AsyncLocalStorage<{readOnly:boolean;documentSave?:string;catalogMetadata?:boolean}>();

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
  }
  async query(text: string, values: unknown[] = [], options: {timeoutMs?:number} = {}): Promise<PostgresResult> {
    try { if((this.queryOnly||this.scope.getStore()?.readOnly) && /\b(?:INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE|CALL|DO|COPY)\b/i.test(text.replace(/'[^']*(?:''[^']*)*'/g,'')))throw new Error("Read transaction cannot write"); const run=()=>this.transport.query(text, values, options.timeoutMs);return await (this.queryOnly&&!this.inTransaction?this.transport.transaction(run,{readOnly:true}):run()); }
    catch(error) {
      if(error instanceof Error && "code" in error) {
        const postgresCode=error.code;
        Object.assign(error,{postgresCode,code:["55P03","40P01","40001"].includes(String(postgresCode)) ? "SQLITE_BUSY" : postgresCode});
      }
      throw error;
    }
  }
  async exec(sql: string) {
    if(/^\s*(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(sql))throw new Error("Use an awaited transaction callback");
    if (this.queryOnly || this.scope.getStore()?.readOnly) throw new Error("Read transaction cannot write");
    await this.query(sql);
    return this;
  }

  prepare(sql: string) {
    const query = bindPostgresParameters(sql),
      execute = this.query.bind(this), isReadOnly = () => this.queryOnly || Boolean(this.scope.getStore()?.readOnly);
    let raw = false,
      pluck = false;
    const run = async (args: unknown[]) => {
      if (this.queryOnly && !/^\s*(?:SELECT|WITH)\b/i.test(sql)) throw new Error("Read transaction cannot write");
      return (await execute(query, args.length === 1 && Array.isArray(args[0]) ? args[0] : args));
    };
    const rows = async (args: unknown[]):Promise<any[]> => {
      const result = (await run(args));
      return result.rows.map((values) => {
        const row = values.map(value => typeof value === "boolean" ? Number(value) : value);
        return pluck ? row[0] : raw ? row : Object.fromEntries(result.fields.map((field, i) => [field, row[i]]));
      });
    };
    const statement = {
      async run(...args: unknown[]) {
        if (isReadOnly()) throw new Error("Read transaction cannot write");
        const result = await run(args);
        return { changes: result.changes, lastInsertRowid: result.rows[0]?.[0] ?? 0 };
      },
      async all(...args: unknown[]) {
        return (await rows(args));
      },
      async iterate(...args: unknown[]) { return (await rows(args)); },
      async get(...args: unknown[]) {
        return (await rows(args))[0];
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
  async readSnapshot<T>(action:()=>T): Promise<Awaited<T>> {
    if(this.inTransaction)return await this.scope.run({readOnly:true},async()=>await action());
    return await this.transport.transaction(() => this.scope.run({readOnly:true},async()=>{await this.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');return await action();}),{readOnly:true});
  }
  /** Shared catalog barrier keeps ACL, location, Office fences and lifecycle changes atomic.
   * Unrelated saves share it; every existing broad writer still takes it exclusively.
   */
  async documentSaveTransaction<T>(documentId:string, action:()=>T):Promise<Awaited<T>> {
    const scope=this.scope.getStore();
    if(scope?.documentSave && (scope.catalogMetadata || scope.documentSave!==documentId))throw new Error('Document transaction cannot join a different scoped catalog transaction');
    return await this.catalogScopedTransaction(7681054, documentId, action);
  }
  /** Group names share one uniqueness domain, distinct from document IDs. */
  async catalogMetadataTransaction<T>(action:()=>T):Promise<Awaited<T>> {
    if(this.scope.getStore()?.documentSave && !this.scope.getStore()?.catalogMetadata)throw new Error('Group metadata cannot join a document transaction');
    return await this.catalogScopedTransaction(7681055, 'group-names', action);
  }
  private async catalogScopedTransaction<T>(namespace:number, key:string, action:()=>T):Promise<Awaited<T>> {
    if(this.inTransaction)return await action(); // caller already owns its broader transaction
    return await this.transport.transaction(async()=>await this.scope.run({readOnly:this.queryOnly,documentSave:key,catalogMetadata:namespace===7681055},async()=>{
      await this.query('SET LOCAL lock_timeout = '+this.busyTimeout);
      await this.query('SELECT pg_advisory_xact_lock_shared($1)',[7681054001]);
      await this.query('SELECT pg_advisory_xact_lock($1::integer,hashtext($2))',[namespace,key]);
      return await action();
    }),{readOnly:this.queryOnly});
  }
  transaction<T, A extends unknown[]>(callback: (...args: A) => T, advisoryLock = 7681054001) {
    const run = async (...args: A): Promise<Awaited<T>> => (await this.transport.transaction(async () => await this.scope.run({readOnly:this.queryOnly||Boolean(this.scope.getStore()?.readOnly),documentSave:this.scope.getStore()?.documentSave,catalogMetadata:this.scope.getStore()?.catalogMetadata}, async () => {await this.transport.query("SET LOCAL lock_timeout = "+this.busyTimeout);return await callback(...args);}), {readOnly:this.queryOnly, advisoryLock:this.queryOnly||this.scope.getStore()?.documentSave ? undefined : advisoryLock}));
    run.deferred = run.immediate = run.exclusive = run;
    return run;
  }
  async pragma(sql: string, options?: {simple?: boolean}): Promise<any> {
    const match = /^\s*(\w+)\s*(?:=\s*(.+))?\s*$/.exec(sql);
    if (!match) throw new Error("Unsupported PostgreSQL pragma: " + sql);
    const [, name, value] = match;
    if (name === 'busy_timeout') {
      if (value !== undefined) {
        const timeout = Number(value); if (!Number.isSafeInteger(timeout) || timeout < 0) throw new Error('Invalid lock timeout');
        this.busyTimeout = timeout;
      }
      return options?.simple ? this.busyTimeout : [{timeout:this.busyTimeout}];
    }
    if (name === 'query_only') { if (value !== undefined) { const enabled = /^(?:ON|1|true)$/i.test(value);  this.queryOnly = enabled; } return options?.simple ? Number(this.queryOnly||this.scope.getStore()?.readOnly) : [{query_only:Number(this.queryOnly||this.scope.getStore()?.readOnly)}]; }
    throw new Error("SQLite pragma is unavailable for PostgreSQL: " + name);
  }
  function(name: string, _options: unknown, _callback: unknown) {
    if (name !== 'yourwiki_title_matches') throw new Error('Unsupported PostgreSQL callback: ' + name);
    return this;
  }
  get inTransaction() {
    return this.scope.getStore() !== undefined;
  }
  async close() {
    this.closed = true;
    return (await this.transport.close());
  }
}
