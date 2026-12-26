import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Runs only against the isolated installation tree produced by install-storage.
const [root, type] = process.argv.slice(2);
if (!root || !['integrated', 'postgres'].includes(type)) throw Error('Invalid PostgreSQL build selection');
if (type === 'integrated') {
  await rm(join(root, 'postgres'), { recursive: true, force: true });
  await writeFile(join(root, 'release/postgres-backup.ts'), `
export const postgresBackup = () => false;
export async function snapshotPostgres(_workspace: string, _destination: string): Promise<void> {
  throw Error('PostgreSQL backup is unavailable in this SQLite installation');
}
export async function verifyPostgresSnapshot(_source: string): Promise<void> {
  throw Error('PostgreSQL backup is unavailable in this SQLite installation');
}
export async function restorePostgresSnapshot(_source: string): Promise<void> {
  throw Error('PostgreSQL backup is unavailable in this SQLite installation');
}
`);
}
