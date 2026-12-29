import {configuredAdminAclExceptions} from './acl-admin-exceptions.ts';
import {lstatSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {databaseEngine, openDatabase, openExistingDatabase, type Database} from './database.ts';

/** PostgreSQL metadata and local object bytes must belong to the same installation. */
export async function verifyWorkspaceBinding(db: Database, databasePath: string): Promise<void> {
  if (databaseEngine() !== 'postgres') return;
  const manifestPath = join(dirname(databasePath), 'installation.json');
  if (!lstatSync(manifestPath).isFile()) throw new Error('Invalid workspace manifest');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const row = (await db.prepare("SELECT workspace_id FROM yourwiki_workspace_binding WHERE id='workspace'").get()) as {workspace_id:string}|undefined;
  if (!row || typeof manifest.workspaceId !== 'string' || row.workspace_id !== manifest.workspaceId)
    throw new Error('Workspace volume and PostgreSQL database belong to different installations');
}

export async function openBoundExistingDatabase(databasePath:string, options:{readonly?:boolean;allowPendingMigrations?:boolean}={}):Promise<Database> {
  if (databaseEngine() === 'sqlite') {
    const file = lstatSync(databasePath);
    if (!file.isFile() || !file.size) throw new Error('Missing initialized database');
  }
  const db=(await openExistingDatabase(databasePath,{...options,adminAclExceptions:configuredAdminAclExceptions(process.env)}));
  try { (await verifyWorkspaceBinding(db,databasePath)); return db; }
  catch(error){ (await db.close()); throw error; }
}

export async function openWorkspaceDatabase(databasePath: string): Promise<Database> {
  const probe=(await openBoundExistingDatabase(databasePath,{readonly:true,allowPendingMigrations:true}));
  (await probe.close());
  return (await openDatabase(databasePath,{adminAclExceptions:configuredAdminAclExceptions(process.env)}));
}
