import {adminAclExceptions,type AdminAclExceptions} from './acl-admin-exceptions.ts';
import {repositorySql} from './repository-sql.ts';
import {providerNames,supportsDriveMounts} from './providers/installed-providers.ts';
import {installProviderOperationWriter} from './providers/provider-operation-writer.ts';
import {performance} from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync } from 'node:fs';
import type Sqlite from 'better-sqlite3';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
function postgresRuntime(): typeof import('./postgres/runtime.ts') { return createRequire(import.meta.url)('./postgres/runtime.ts'); }
function postgresSchema(): typeof import('./postgres/product-schema.ts') { return createRequire(import.meta.url)('./postgres/product-schema.ts'); }
import {validateSessionConfiguration} from './auth/sessions.ts';
import {asyncSqlite} from './sqlite-async.ts';
import { applicationId, migrations, migrationForeignKeyRebuilds } from './schema.ts';
export interface Database extends Omit<Sqlite.Database, 'prepare'|'exec'|'pragma'|'close'|'transaction'> {
 readonly adminAclExceptions?:AdminAclExceptions;
 prepare(sql:string): {get(...args:any[]):Promise<any>;all(...args:any[]):Promise<any[]>;run(...args:any[]):Promise<Sqlite.RunResult>;iterate(...args:any[]):Promise<any[]>;raw(value?:boolean):any;pluck(value?:boolean):any};
 exec(sql:string):Promise<any>;
 pragma(sql:string,options?:any):Promise<any>;
 close():Promise<void>;
 readSnapshot<T>(action:()=>T):Promise<Awaited<T>>;
 transaction<T,A extends unknown[]>(action:(...args:A)=>T):{(...args:A):Promise<Awaited<T>>;immediate(...args:A):Promise<Awaited<T>>;deferred(...args:A):Promise<Awaited<T>>};
}
export async function transaction<T>(db: Database, action: () => T): Promise<Awaited<T>> {
 return (await db.transaction(action).immediate());
}
/** Narrow opt-in for source saves; SQLite retains its single-writer transaction. */
export async function documentSaveTransaction<T>(db:Database,documentId:string,action:()=>T):Promise<Awaited<T>> {
 const scoped=db as Database & {documentSaveTransaction?:<V>(id:string,action:()=>V)=>Promise<Awaited<V>>};
 return scoped.documentSaveTransaction ? await scoped.documentSaveTransaction(documentId,action) : await transaction(db,action);
}
/** Only group name/create metadata; ACL, membership and lifecycle retain broad exclusion. */
export async function catalogMetadataTransaction<T>(db:Database,action:()=>T):Promise<Awaited<T>> {
 const scoped=db as Database & {catalogMetadataTransaction?:<V>(action:()=>V)=>Promise<Awaited<V>>};
 return scoped.catalogMetadataTransaction ? await scoped.catalogMetadataTransaction(action) : await transaction(db,action);
}
export async function readTransaction<T>(db: Database, action: () => T): Promise<Awaited<T>> {
 return await db.readSnapshot(action);
}

export function databaseEngine(env: NodeJS.ProcessEnv = process.env): 'sqlite'|'postgres' {
  const type = env.YOURWIKI_DATABASE_TYPE ?? 'integrated';
  if (type === 'postgres' || type === 'postgresql') return 'postgres';
  if (!['integrated','sqlite'].includes(type)) throw new Error('Unsupported database type');
  if (env.YOURWIKI_DATABASE_URL || env.YOURWIKI_DATABASE_URL_FILE) throw new Error('PostgreSQL URL requires PostgreSQL database type');
  return 'sqlite';
}
function postgresUrl(): string {
  if (process.env.YOURWIKI_DATABASE_URL && process.env.YOURWIKI_DATABASE_URL_FILE) throw new Error('Configure one PostgreSQL URL source');
  const address = process.env.YOURWIKI_DATABASE_URL_FILE ? readFileSync(process.env.YOURWIKI_DATABASE_URL_FILE,'utf8').trim() : process.env.YOURWIKI_DATABASE_URL;
  if (!address) throw new Error('PostgreSQL URL is required');
  const parsed = new URL(address);
  if (!['postgres:','postgresql:'].includes(parsed.protocol) || !parsed.hostname || !parsed.pathname.slice(1)) throw new Error('Invalid PostgreSQL URL');
  return address;
}
function sqliteDriver(): typeof Sqlite { return createRequire(import.meta.url)('better-sqlite3'); }

/** Open an existing configured engine without creating or migrating its schema. */
export async function openExistingDatabase(path: string, options: {readonly?:boolean;allowPendingMigrations?:boolean;adminAclExceptions?:AdminAclExceptions} = {}): Promise<Database> {
  const policy=adminAclExceptions(options.adminAclExceptions);
  const bindPolicy=<T extends object>(db:T):T=>Object.defineProperty(db,'adminAclExceptions',{value:policy,enumerable:false,writable:false});
  if (databaseEngine() === 'postgres') {
    const db = new (postgresRuntime().PostgresDatabase)(postgresUrl());
    try { (await postgresSchema().assertPostgresProductSchema(db,options.allowPendingMigrations)); if (options.readonly) (await db.pragma('query_only=ON')); return bindPolicy(db) as unknown as Database; }
    catch (error) { (await db.close()); throw error; }
  }
  const Sqlite = sqliteDriver();
  const db = asyncSqlite(installProviderOperationWriter(new Sqlite(path,{readonly:options.readonly,fileMustExist:true})  ) as unknown as Sqlite.Database);
  if ((await db.pragma('application_id',{simple:true})) !== applicationId) { (await db.close()); throw new Error('Not a YourWiki database'); }
  return bindPolicy(db);
}

export async function openDatabase(path: string, options:{adminAclExceptions?:AdminAclExceptions}={}): Promise<Database> {
  (await validateSessionConfiguration());
  const policy=adminAclExceptions(options.adminAclExceptions);
  const bindPolicy=<T extends object>(db:T):T=>Object.defineProperty(db,'adminAclExceptions',{value:policy,enumerable:false,writable:false});
  if (databaseEngine() === 'postgres') {
    const db = new (postgresRuntime().PostgresDatabase)(postgresUrl());
    try { (await postgresSchema().initializePostgresProductSchema(db)); return bindPolicy(db) as unknown as Database; }
    catch (error) { (await db.close()); throw error; }
  }
  const Sqlite = sqliteDriver();
  const existed = path !== ':memory:' && existsSync(path);
  const db = asyncSqlite(installProviderOperationWriter(new Sqlite(path)  ) as unknown as Sqlite.Database);
  try {
    if (!existed && path !== ':memory:') chmodSync(path, 0o600);
    const tables = (await db.prepare(repositorySql(db,"SELECT name FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'","SELECT name FROM (SELECT tablename AS name,'table' AS type FROM pg_tables WHERE schemaname='public') AS sqlite_master WHERE name NOT GLOB 'sqlite_*'")).all());
    const marker = (await db.pragma('application_id', { simple: true }));
    if ((tables.length || marker !== 0 || (await db.pragma('user_version', { simple: true })) !== 0) && marker !== applicationId) {
      throw new Error('Refusing to modify a foreign or legacy database');
    }
    if (tables.some(table => (table as {name:string}).name === 'provider_connections')) {
      const connected = (await db.prepare('SELECT DISTINCT provider FROM provider_connections WHERE enabled=1').all()) as {provider:string}[];
      const missing = connected.filter(row => !providerNames.some(name => name === row.provider));
      if (missing.length) throw new Error('Storage drivers required by this workspace: ' + missing.map(row => row.provider).join(', '));
    }
    if (!supportsDriveMounts && tables.some(table => (table as {name:string}).name === 'rclone_drive_mounts')) {
      const mount = (await db.prepare('SELECT 1 FROM rclone_drive_mounts m JOIN provider_connections p ON p.id=m.connection_id WHERE p.enabled=1 LIMIT 1').get());
      if (mount) throw new Error('This workspace requires the Google Drive rclone transport');
    }
    (await db.pragma('foreign_keys = ON'));
    (await db.pragma('busy_timeout = 5000'));
    if (tables.length) {
      const applied = (await db.prepare('SELECT version,checksum FROM schema_migrations ORDER BY version').all()) as { version: number; checksum: string }[];
      if (applied.some(row => row.version > migrations.length)) throw new Error('Database schema is newer than this runtime');
      for (let index = 0; index < applied.length; index++) {
        const row = applied[index];
        const sql = migrations[row.version - 1];
        if (row.version !== index + 1 || !sql || row.checksum !== digest(sql)) throw new Error('Migration checksum mismatch');
      }
    }
    (await db.pragma('journal_mode = WAL'));
    (await db.pragma('synchronous = FULL'));
    const rebuild = (await (async()=>{const out=[];for(const [i,v] of migrationForeignKeyRebuilds.entries()){const yes=await (async version => !tables.length || !(await db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(version)))(v);if(yes)return true;}return false;})());
    if (rebuild) (await db.pragma('foreign_keys = OFF'));
    try { (await transaction(db, async () => {
      (await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY, checksum TEXT NOT NULL
      )`));
      for (const [index, sql] of migrations.entries()) {
        const version = index + 1;
        if (!(await db.prepare('SELECT version FROM schema_migrations WHERE version=?').get(version))) {
          (await db.exec(sql));
          (await db.prepare('INSERT INTO schema_migrations(version,checksum) VALUES(?,?)').run(version, digest(sql)));
        }
      }
      if (rebuild && ((await db.pragma('foreign_key_check')) as unknown[]).length) throw new Error('Migration foreign key validation failed');
      (await db.pragma(`application_id = ${applicationId}`));
    })); } finally { if (rebuild) (await db.pragma('foreign_keys = ON')); }
    if ((await db.pragma('foreign_keys', { simple: true })) !== 1) throw new Error('Foreign key enforcement unavailable');
    return bindPolicy(db);
  } catch (error) {
    (await db.close());
    throw error;
  }
}

function digest(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}
