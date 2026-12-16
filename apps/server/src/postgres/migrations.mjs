import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const filenames = ['001-directory.sql','002-document-metadata.sql','003-jobs.sql','004-sessions.sql','005-previews.sql','006-oidc-state.sql'];
export async function readMigrations() {
  return Promise.all(filenames.map(async (name, index) => {
    const sql = await readFile(new URL('../../migrations/postgres/' + name, import.meta.url), 'utf8');
    return {version:index + 1, checksum:createHash('sha256').update(sql).digest('hex'), sql};
  }));
}

export async function migratePostgres(pool) {
  const migrations = await readMigrations();
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL search_path = public, pg_catalog");
    await client.query('SELECT pg_advisory_xact_lock(7681054000)');
    const {rows:[state]} = await client.query("SELECT to_regclass('public.yourwiki_schema_migrations') IS NOT NULL AS installed");
    if (!state.installed) {
      const tables = await client.query("SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','v','m','f','S') LIMIT 1");
      if (tables.rowCount) throw Error('Refusing to initialize a nonempty foreign schema');
      await client.query('CREATE TABLE yourwiki_schema_migrations(version integer PRIMARY KEY, checksum text NOT NULL)');
    }
    const {rows} = await client.query('SELECT version,checksum FROM yourwiki_schema_migrations ORDER BY version');
    if (rows.length > migrations.length) throw Error('Unsupported newer Wiki schema');
    for (const [index, row] of rows.entries()) {
      if (row.version !== index+1 || migrations[index].checksum !== row.checksum) throw Error('Wiki migration ledger mismatch');
    }
    for (const entry of migrations.slice(rows.length)) {
      await client.query(entry.sql);
      await client.query('INSERT INTO yourwiki_schema_migrations(version,checksum) VALUES($1,$2)', [entry.version,entry.checksum]);
    }
    await client.query('COMMIT');
    return {from:rows.length,to:migrations.length};
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally { client.release(discard); }
}
