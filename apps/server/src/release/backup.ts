import {repositorySql} from '../repository-sql.ts';
import {asyncSqlite} from '../sqlite-async.ts';
import {installProviderOperationWriter} from '../providers/provider-operation-writer.ts';
import {withBackupPause} from '../maintenance-state.ts';
import {postgresBackup,snapshotPostgres,verifyPostgresSnapshot,restorePostgresSnapshot} from './postgres-backup.ts';
import {openDatabase} from '../database.ts';
import {verifyWorkspaceBinding} from '../workspace-binding.ts';
import {SecretConfigs} from '../providers/secret-config.ts';
import {verifyStoredReferences} from './backup-references.ts';
import {createHash} from 'node:crypto';
import {withBackupStage} from '@yourworkspace/service/backup-stage';
import {createReadStream} from 'node:fs';
import {lstat,readdir,mkdir,copyFile,rename,readFile} from 'node:fs/promises';
import {join,dirname,relative,isAbsolute,resolve,sep} from 'node:path';
import type Sqlite from 'better-sqlite3';
import {createRequire} from 'node:module';
const sqliteDriver=():typeof Sqlite=>createRequire(import.meta.url)('better-sqlite3');
import {applicationId} from '../schema.ts';
import {loadSecretCodec} from '../providers/secret-key.ts';
import {workspacePaths,durableFile,syncDirectory,syncTree} from './workspace.ts';
function inside(parent:string,child:string){const path=relative(resolve(parent),resolve(child));return path===''||path!=='..'&&!path.startsWith('..'+sep)&&!isAbsolute(path);}
type Entry={path:string;size:number;sha256:string};
type Manifest={version:1;createdAt:number;files:Entry[];sourceWorkspace?:string;externalOriginals?:boolean;database?:'postgres'};
export async function sha256File(path:string){const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');}
async function absent(path:string){try{await lstat(path);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}throw new Error('DESTINATION_EXISTS');}
async function* files(root:string,prefix=''):AsyncGenerator<string>{for(const entry of await readdir(join(root,prefix),{withFileTypes:true})){const name=join(prefix,entry.name);if(name==='storage/read-cache')continue;if(entry.isSymbolicLink()||!entry.isFile()&&!entry.isDirectory())throw new Error('UNSAFE_BACKUP_ENTRY');if(entry.isDirectory())yield* files(root,name);else yield name;}}
async function validateDatabase(path:string,keyPath:string){const db=new (sqliteDriver())(path,{readonly:true,fileMustExist:true});let codec:Awaited<Awaited<ReturnType<typeof loadSecretCodec>>>|undefined;try{codec=await loadSecretCodec(keyPath);if(db.pragma('application_id',{simple:true})!==applicationId||JSON.stringify(db.pragma('quick_check'))!==JSON.stringify([{quick_check:'ok'}])||(db.pragma('foreign_key_check') as unknown[]).length)throw new Error('INVALID_BACKUP_DATABASE');for(const table of ['provider_connections','content_ai_settings','google_application_settings']){if(!db.prepare(repositorySql(db,"SELECT 1 FROM sqlite_master WHERE type='table' AND name=?","SELECT 1 FROM (SELECT tablename AS name,'table' AS type FROM pg_tables WHERE schemaname='public') AS sqlite_master WHERE type='table' AND name=?")).get(table))continue;for(const row of db.prepare(`SELECT encrypted_config FROM ${table}`).iterate() as Iterable<{encrypted_config:string}>){if(row.encrypted_config){const plain=codec.decrypt(row.encrypted_config);plain.fill(0);}}}}finally{db.close();codec?.close();}}
/** Caller must hold the release exclusive lock (all three runtime processes hold shared locks). */
export async function createBackup(workspace:string,destination:string,options:{online?:boolean}={}){
 return (await withBackupPause(workspace,async ()=>(await snapshotWorkspace(workspace,destination,options))));
}
async function snapshotWorkspace(workspace:string,destination:string,options:{online?:boolean}={}){
 if(!isAbsolute(destination)||inside(workspace,destination))throw new Error('INVALID_DESTINATION');await absent(destination);const source=workspacePaths(workspace);if(!postgresBackup())await validateDatabase(source.databasePath,source.secretKeyPath);await mkdir(dirname(destination),{recursive:true,mode:0o700});
 return (await withBackupStage(destination+'.partial-',async temporary=>{const entries:Entry[]=[];if(postgresBackup())await snapshotPostgres(workspace,temporary);else if(options.online){const snapshot=new (sqliteDriver())(source.databasePath,{readonly:true,fileMustExist:true});try{await snapshot.backup(join(temporary,'database.sqlite3'));}finally{snapshot.close();}}for await(const name of files(workspace)){if(['database.sqlite3','database.sqlite3-wal','database.sqlite3-shm','database.pgdump','backup-storage-references.json','backup-manifest.json'].includes(name))continue;const target=join(temporary,name);await mkdir(dirname(target),{recursive:true,mode:0o700});await copyFile(join(workspace,name),target);const handle=await import('node:fs/promises').then(async fs=>(await fs.open(target,'r+')));try{await handle.chmod(0o600);await handle.sync();}finally{await handle.close();}}
 if(!postgresBackup()&&!options.online){const db=new (sqliteDriver())(source.databasePath,{readonly:true,fileMustExist:true});try{await db.backup(join(temporary,'database.sqlite3'));}finally{db.close();}}
 if(!postgresBackup()){const standalone=asyncSqlite(installProviderOperationWriter(new (sqliteDriver())(join(temporary,'database.sqlite3'))));try{(await standalone.pragma('journal_mode = DELETE'));}finally{(await standalone.close());}await verifyStoredReferences(temporary);}else await verifyPostgresSnapshot(temporary);
 for await(const name of files(temporary)){const info=await lstat(join(temporary,name));const digest=await sha256File(join(temporary,name)),blob=/(?:^|\/)blobs\/([a-f0-9]{2})\/([a-f0-9]{62})$/.exec(name);if(blob&&digest!==blob[1]+blob[2])throw new Error('CORRUPT_STORAGE_BLOB');entries.push({path:name.split('\\').join('/'),size:info.size,sha256:digest});}entries.sort((a,b)=>a.path.localeCompare(b.path));await durableFile(join(temporary,'backup-manifest.json'),JSON.stringify({version:1,createdAt:Date.now(),files:entries,...(postgresBackup()?{database:'postgres' as const}:{}),sourceWorkspace:resolve(workspace),...(entries.some(e=>e.path==='storage/rclone-originals.json')?{externalOriginals:true}:{})} satisfies Manifest)+'\n');await syncTree(temporary);await rename(temporary,destination);await syncDirectory(dirname(destination));return {status:'backed-up',files:entries.length,...(entries.some(e=>e.path==='storage/rclone-originals.json')?{externalOriginals:true}:{})};}));
}
export async function verifyBackup(source:string){const rootInfo=await lstat(source);if(!rootInfo.isDirectory()||rootInfo.isSymbolicLink())throw new Error('INVALID_BACKUP');const info=await lstat(join(source,'backup-manifest.json'));if(!info.isFile()||info.isSymbolicLink()||info.size>32*1024**2)throw new Error('INVALID_BACKUP_MANIFEST');const manifest=JSON.parse(await readFile(join(source,'backup-manifest.json'),'utf8')) as Manifest;if(manifest.sourceWorkspace!==undefined&&(typeof manifest.sourceWorkspace!=='string'||!isAbsolute(manifest.sourceWorkspace)||manifest.sourceWorkspace.includes('\0')))throw new Error('INVALID_BACKUP_MANIFEST');if(manifest.version!==1||!Array.isArray(manifest.files)||manifest.files.length>1000000)throw new Error('INVALID_BACKUP_MANIFEST');const expected=new Set<string>();for(const entry of manifest.files){if(typeof entry.path!=='string'||entry.path==='backup-manifest.json'||isAbsolute(entry.path)||entry.path.includes('\\')||entry.path.split('/').some(part=>!part||part==='.'||part==='..')||expected.has(entry.path)||!Number.isSafeInteger(entry.size)||entry.size<0||!/^[a-f0-9]{64}$/.test(entry.sha256))throw new Error('INVALID_BACKUP_MANIFEST');expected.add(entry.path);const path=join(source,entry.path),stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==entry.size||await sha256File(path)!==entry.sha256)throw new Error('BACKUP_CHECKSUM_MISMATCH');}for await(const name of files(source))if(name!=='backup-manifest.json'&&!expected.has(name))throw new Error('UNLISTED_BACKUP_FILE');if(manifest.database!==undefined&&manifest.database!=='postgres')throw new Error('INVALID_BACKUP_MANIFEST');if(![...(manifest.database==='postgres'?['database.pgdump','backup-storage-references.json']:['database.sqlite3']),'encryption.key','installation.json'].every(name=>expected.has(name)))throw new Error('INCOMPLETE_BACKUP');if(expected.has('storage/rclone-originals.json')&&manifest.externalOriginals!==true)throw new Error('MISSING_EXTERNAL_STORAGE_NOTICE');if(manifest.database==='postgres')await verifyPostgresSnapshot(source);else{await validateDatabase(join(source,'database.sqlite3'),join(source,'encryption.key'));await verifyStoredReferences(source);}return manifest;}
export async function restoreBackup(source:string,destination:string){
 await absent(destination);
 if(!isAbsolute(destination)||inside(source,destination))throw new Error('INVALID_DESTINATION');
 const manifest=await verifyBackup(source);
 const postgres=postgresBackup();
 if((manifest.database==='postgres')!==postgres)throw Error('BACKUP_DATABASE_MISMATCH');
 return (await withBackupStage(destination+'.restore-',async temporary=>{
  for(const entry of manifest.files){
   const target=join(temporary,entry.path);
   await mkdir(dirname(target),{recursive:true,mode:0o700});
   await copyFile(join(source,entry.path),target);
   const fs=await import('node:fs/promises'),file=await fs.open(target,'r+');
   try{await file.chmod(0o600);await file.sync();}finally{await file.close();}
   if(await sha256File(target)!==entry.sha256)throw new Error('SOURCE_CHANGED');
  }
  await mkdir(join(temporary,'storage'),{recursive:true,mode:0o700});
  if(postgres){
   await syncTree(temporary);
   await absent(destination);
   await restorePostgresSnapshot(temporary);
  }
  await fenceRestoredWorkspace(temporary,destination,manifest.sourceWorkspace);
  const database=join(temporary,'database.sqlite3');
  if(postgres){
   const db=(await openDatabase(database));
   try{(await verifyWorkspaceBinding(db,database));await verifyStoredReferences(temporary,db);}finally{(await db.close());}
  }else{
   await validateDatabase(database,join(temporary,'encryption.key'));
   await syncTree(temporary);
  }
  await absent(destination);
  await rename(temporary,destination);
  await syncDirectory(dirname(destination));
  return {status:'restored',files:manifest.files.length,sessionsRevoked:true,providerConnectionsDisabled:true};
 }));
}

/** A restored copy is a new execution boundary: old browser/WOPI capabilities and
 * provider baselines must not authorize writes from two installations. */
async function fenceRestoredWorkspace(temporary:string,destination:string,sourceWorkspace?:string){
 const db=postgresBackup()?(await openDatabase(join(temporary,'database.sqlite3'))):asyncSqlite(installProviderOperationWriter(new (sqliteDriver())(join(temporary,'database.sqlite3')))),codec=await loadSecretCodec(join(temporary,'encryption.key'));
 try{const configs=new SecretConfigs(codec),has=async (table:string)=>!!(await db.prepare(repositorySql(db,"SELECT 1 FROM sqlite_master WHERE type='table' AND name=?","SELECT 1 FROM (SELECT tablename AS name,'table' AS type FROM pg_tables WHERE schemaname='public') AS sqlite_master WHERE type='table' AND name=?")).get(table));if(!postgresBackup())(await db.pragma('foreign_keys=ON'));(await db.transaction(async ()=>{
  if((await has('provider_backups')))(await db.exec("UPDATE provider_backups SET state='error',error_code='BACKUP_RESTORED' WHERE state='running'"));
  if((await has('office_tokens')))(await db.exec('DELETE FROM office_tokens'));
  if((await has('sessions')))(await db.exec('DELETE FROM sessions'));
  if((await has('office_sessions')))(await db.exec('UPDATE office_sessions SET expires_at=0,lock_expires_at=0'));
  if((await has('app_state')))(await db.exec('UPDATE app_state SET acl_epoch=acl_epoch+1 WHERE id=1'));
  if((await has('provider_connections')))for(const row of (await db.prepare('SELECT id,provider,encrypted_config,revision FROM provider_connections').all()) as {id:string;provider:string;encrypted_config:string;revision:number}[]){let cipher=row.encrypted_config;
   if(row.provider==='local'&&sourceWorkspace){const value=configs.decrypt(cipher);if(typeof value.root==='string'&&inside(sourceWorkspace,value.root)){value.root=join(destination,relative(sourceWorkspace,value.root));cipher=configs.encrypt(value);}}
   if(row.revision>=Number.MAX_SAFE_INTEGER)throw new Error('CONNECTION_REVISION_EXHAUSTED');
   (await db.prepare('UPDATE provider_connections SET enabled=0,revision=revision+1,encrypted_config=?,updated_at=? WHERE id=?').run(cipher,Date.now(),row.id));
   if((await has('provider_connection_changes')))(await db.prepare('INSERT INTO provider_connection_changes(connection_id,revision,created_at) VALUES(?,?,?)').run(row.id,row.revision+1,Date.now()));
  }
 })());}finally{(await db.close());codec.close();}
}
