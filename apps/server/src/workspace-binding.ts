import {lstatSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {databaseEngine, openDatabase, openExistingDatabase, type Database} from './database.ts';

/** PostgreSQL metadata and local object bytes must belong to the same installation. */
export function verifyWorkspaceBinding(db: Database, databasePath: string): void {
  if (databaseEngine() !== 'postgres') return;
  const manifestPath = join(dirname(databasePath), 'installation.json');
  if (!lstatSync(manifestPath).isFile()) throw new Error('Invalid workspace manifest');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const row = db.prepare("SELECT workspace_id FROM yourwiki_workspace_binding WHERE id='workspace'").get() as {workspace_id:string}|undefined;
  if (!row || typeof manifest.workspaceId !== 'string' || row.workspace_id !== manifest.workspaceId)
    throw new Error('Workspace volume and PostgreSQL database belong to different installations');
}

export function openBoundExistingDatabase(databasePath:string, options:{readonly?:boolean;allowPendingMigrations?:boolean}={}):Database {
  if (databaseEngine() === 'sqlite') {
    const file = lstatSync(databasePath);
    if (!file.isFile() || !file.size) throw new Error('Missing initialized database');
  }
  const db=openExistingDatabase(databasePath,options);
  try { verifyWorkspaceBinding(db,databasePath); return db; }
  catch(error){ db.close(); throw error; }
}

export function openWorkspaceDatabase(databasePath: string): Database {
  const probe=openBoundExistingDatabase(databasePath,{readonly:true,allowPendingMigrations:true});
  probe.close();
  return openDatabase(databasePath);
}
