// Explicit native-PG worker entrypoint. This does not select PostgreSQL for the web application.
import {isAbsolute} from 'node:path';
import {readFile, lstat} from 'node:fs/promises';
import pg from './node_modules/pg/lib/index.js';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {PostgresPreviewWorker} from '../../apps/server/src/postgres/preview-worker.ts';

let pool;
try {
  const [root, flag, officeRoot, ...extra] = process.argv.slice(2);
  if (!root || !isAbsolute(root) || extra.length || (flag !== undefined && (flag !== '--office-root' || !officeRoot || !isAbsolute(officeRoot))))
    throw Error('Invalid arguments');
  const {YOURWIKI_DATABASE_URL: url, YOURWIKI_DATABASE_URL_FILE: file} = process.env;
  if (Boolean(url) === Boolean(file)) throw Error('Configure exactly one PostgreSQL URL source');
  const connectionString = url || (await readFile(file, 'utf8')).trim();
  if (!/^postgres(?:ql)?:\/\//.test(connectionString)) throw Error('Invalid PostgreSQL URL');
  if (!(await lstat(root)).isDirectory()) throw Error('Missing initialized blob root');
  // rclone originals still depend on the SQLite workspace; reject that mode before opening storage.
  try {await lstat(`${root}/rclone-originals.json`); throw Error('PostgreSQL rclone originals unavailable');}
  catch (error) {if (error.code !== 'ENOENT') throw error;}
  pool = new pg.Pool({connectionString, max: 4, connectionTimeoutMillis: 5000,
    statement_timeout: 10000, idle_in_transaction_session_timeout: 15000});
  const controller = new AbortController();
  pool.on('error', () => controller.abort());
  await pool.query('SELECT 1 FROM yourwiki_schema_migrations LIMIT 1');
  const store = await BlobStore.open(root);
  const stop = () => controller.abort();
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  try {
    console.info('YourWiki native PostgreSQL prepared-source worker started.');
    await new PostgresPreviewWorker(pool, store, {office: officeRoot ? {officeRoot} : undefined}).run(controller.signal);
  } finally {process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);}
} catch {
  // Connection errors can contain credentials. Log only the failure category.
  console.error('PostgreSQL preview worker stopped: check explicit URL, migrations, blob path and runtime dependencies.');
  process.exitCode = 1;
} finally {await pool?.end();}
