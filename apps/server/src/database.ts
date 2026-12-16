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
import { applicationId, migrations, migrationForeignKeyRebuilds } from './schema.ts';
export type Database = Sqlite.Database;

function executeTransaction<T>(db: Database, action: () => T, mode: 'immediate' | 'deferred'): T {
  if (Object.prototype.toString.call(action) === '[object AsyncFunction]') throw new Error('Database transaction callbacks must be synchronous');
  const timing = process.env.YOURWIKI_SLOW_TRANSACTIONS === '1', started = timing ? performance.now() : 0;
  let entered = 0;
  const run = db.transaction(() => {
    if (timing) entered = performance.now();
    const value = action();
    if (value && typeof (value as any).then === 'function') throw new Error('Database transaction callbacks must be synchronous');
    return value;
  });
  try { return mode === 'immediate' ? run.immediate() : run.deferred(); }
  finally {
    if (timing) {
      const ended = performance.now();
      if (ended - started >= 500) console.warn(JSON.stringify({slowTransaction: true, mode, waitMs: Math.round((entered || ended) - started), heldMs: entered ? Math.round(ended - entered) : 0, callsite: new Error().stack?.split('\n').slice(2, 6)}));
    }
  }
}

export function transaction<T>(db: Database, action: () => T): T {
  return executeTransaction(db, action, 'immediate');
}

/** Consistent WAL metadata snapshot without reserving the writer lock; reject accidental writes. */
export function readTransaction<T>(db: Database, action: () => T): T {
  if ('readSnapshot' in db && typeof db.readSnapshot === 'function') return db.readSnapshot(action);
  const wasReadOnly = db.pragma('query_only', { simple: true }) === 1;
  if (!wasReadOnly) db.pragma('query_only = ON');
  try { return executeTransaction(db, action, 'deferred'); }
  finally { if (!wasReadOnly) db.pragma('query_only = OFF'); }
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
export function openExistingDatabase(path: string, options: {readonly?:boolean;allowPendingMigrations?:boolean} = {}): Database {
  if (databaseEngine() === 'postgres') {
    const db = new (postgresRuntime().PostgresDatabase)(postgresUrl());
    try { postgresSchema().assertPostgresProductSchema(db,options.allowPendingMigrations); if (options.readonly) db.pragma('query_only=ON'); return db as unknown as Database; }
    catch (error) { db.close(); throw error; }
  }
  const Sqlite = sqliteDriver();
  const db = installProviderOperationWriter(new Sqlite(path,{readonly:options.readonly,fileMustExist:true}));
  if (db.pragma('application_id',{simple:true}) !== applicationId) { db.close(); throw new Error('Not a YourWiki database'); }
  return db;
}

export function openDatabase(path: string): Database {
  validateSessionConfiguration();
  if (databaseEngine() === 'postgres') {
    const db = new (postgresRuntime().PostgresDatabase)(postgresUrl());
    try { postgresSchema().initializePostgresProductSchema(db); return db as unknown as Database; }
    catch (error) { db.close(); throw error; }
  }
  const Sqlite = sqliteDriver();
  const existed = path !== ':memory:' && existsSync(path);
  const db = installProviderOperationWriter(new Sqlite(path));
  try {
    if (!existed && path !== ':memory:') chmodSync(path, 0o600);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'").all();
    const marker = db.pragma('application_id', { simple: true });
    if ((tables.length || marker !== 0 || db.pragma('user_version', { simple: true }) !== 0) && marker !== applicationId) {
      throw new Error('Refusing to modify a foreign or legacy database');
    }
    if (tables.some(table => (table as {name:string}).name === 'provider_connections')) {
      const connected = db.prepare('SELECT DISTINCT provider FROM provider_connections WHERE enabled=1').all() as {provider:string}[];
      const missing = connected.filter(row => !providerNames.some(name => name === row.provider));
      if (missing.length) throw new Error('Storage drivers required by this workspace: ' + missing.map(row => row.provider).join(', '));
    }
    if (!supportsDriveMounts && tables.some(table => (table as {name:string}).name === 'rclone_drive_mounts')) {
      const mount = db.prepare('SELECT 1 FROM rclone_drive_mounts m JOIN provider_connections p ON p.id=m.connection_id WHERE p.enabled=1 LIMIT 1').get();
      if (mount) throw new Error('This workspace requires the Google Drive rclone transport');
    }
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    if (tables.length) {
      const applied = db.prepare('SELECT version,checksum FROM schema_migrations ORDER BY version').all() as { version: number; checksum: string }[];
      if (applied.some(row => row.version > migrations.length)) throw new Error('Database schema is newer than this runtime');
      for (let index = 0; index < applied.length; index++) {
        const row = applied[index];
        const sql = migrations[row.version - 1];
        if (row.version !== index + 1 || !sql || row.checksum !== digest(sql)) throw new Error('Migration checksum mismatch');
      }
    }
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    const rebuild = migrationForeignKeyRebuilds.some(version => !tables.length || !db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(version));
    if (rebuild) db.pragma('foreign_keys = OFF');
    try { transaction(db, () => {
      db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY, checksum TEXT NOT NULL
      )`);
      for (const [index, sql] of migrations.entries()) {
        const version = index + 1;
        if (!db.prepare('SELECT version FROM schema_migrations WHERE version=?').get(version)) {
          db.exec(sql);
          db.prepare('INSERT INTO schema_migrations(version,checksum) VALUES(?,?)').run(version, digest(sql));
        }
      }
      if (rebuild && (db.pragma('foreign_key_check') as unknown[]).length) throw new Error('Migration foreign key validation failed');
      db.pragma(`application_id = ${applicationId}`);
    }); } finally { if (rebuild) db.pragma('foreign_keys = ON'); }
    if (db.pragma('foreign_keys', { simple: true }) !== 1) throw new Error('Foreign key enforcement unavailable');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function digest(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}
