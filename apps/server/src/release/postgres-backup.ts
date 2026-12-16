import {applyLibpqOptions} from './sdk-libpq.ts';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {openExistingDatabase} from '../database.ts';
import {verifyWorkspaceBinding} from '../workspace-binding.ts';
import {loadSecretCodec} from '../providers/secret-key.ts';
import {verifyStoredReferences} from './backup-references.ts';
import {durableFile} from './workspace.ts';
import {sha256File} from './backup.ts';
const execute=promisify(execFile);
export const postgresBackup=()=>process.env.YOURWIKI_DATABASE_TYPE==='postgres';
async function toolEnvironment(offline=false){
 const direct=process.env.YOURWIKI_DATABASE_URL,file=process.env.YOURWIKI_DATABASE_URL_FILE;
 if(direct&&file||(!direct&&!file&&!offline))throw Error('INVALID_POSTGRES_CONFIGURATION');
 const url=direct??(file?(await readFile(file,'utf8')).trim():'');
 const env={...process.env};
 if(url){
  const parsed=new URL(url);
  env.PGHOST=parsed.hostname.replace(/^\[|\]$/g,'');env.PGPORT=parsed.port||'5432';env.PGUSER=decodeURIComponent(parsed.username);env.PGPASSWORD=decodeURIComponent(parsed.password);env.PGDATABASE=decodeURIComponent(parsed.pathname.slice(1));
  applyLibpqOptions(parsed,env);
 }
 return env;
}
async function command(binary:string,args:string[]){
 const env=await toolEnvironment(binary==='pg_restore'&&args.includes('--list'));
 try{return (await execute(binary,args,{env,maxBuffer:32*1024**2})).stdout;}
 catch{throw Error('POSTGRES_BACKUP_OPERATION_FAILED');}
}
export async function snapshotPostgres(workspace:string,destination:string){
 await toolEnvironment();
 const db=openExistingDatabase(join(workspace,'database.sqlite3'));
 try{
  verifyWorkspaceBinding(db,join(workspace,'database.sqlite3'));
  // Export one MVCC snapshot for both SQL and immutable payload references.
  db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const {snapshot,pid}=db.prepare('SELECT pg_export_snapshot() AS snapshot, pg_backend_pid() AS pid').get() as {snapshot:string;pid:number};
  await command('pg_dump',['--format=custom','--no-owner','--no-privileges','--snapshot='+snapshot,'--file='+join(destination,'database.pgdump')]);
  const references=new Map<string,number>();
  await verifyStoredReferences(workspace,db,references);
  const codec=await loadSecretCodec(join(workspace,'encryption.key'));
  try{for(const table of ['provider_connections','content_ai_settings','google_application_settings'])for(const row of db.prepare(`SELECT encrypted_config FROM ${table}`).all() as {encrypted_config:string}[])if(row.encrypted_config){const plain=codec.decrypt(row.encrypted_config);plain.fill(0);}}finally{codec.close();}
  await durableFile(join(destination,'backup-storage-references.json'),JSON.stringify([...references].map(([digest,size])=>({digest,size})))+'\n');
  const check=db.prepare("SELECT pg_backend_pid() AS pid, current_setting('transaction_read_only') AS readonly").get() as {pid:number;readonly:string};
  if(check.pid!==pid||check.readonly!=='on')throw Error('POSTGRES_SNAPSHOT_CONNECTION_CHANGED');
  db.exec('COMMIT');
 }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}finally{db.close();}
}
export async function verifyPostgresSnapshot(source:string){
 await command('pg_restore',['--list',join(source,'database.pgdump')]);
 const references=JSON.parse(await readFile(join(source,'backup-storage-references.json'),'utf8')) as {digest:string;size:number}[];
 if(!Array.isArray(references)||references.length>1000000)throw Error('INVALID_STORAGE_REFERENCE');
 for(const row of references){
  if(!/^[a-f0-9]{64}$/.test(row.digest)||!Number.isSafeInteger(row.size)||row.size<0)throw Error('INVALID_STORAGE_REFERENCE');
  const path=join(source,'storage','blobs',row.digest.slice(0,2),row.digest.slice(2)),info=await lstat(path);
  if(!info.isFile()||info.isSymbolicLink()||info.size!==row.size||await sha256File(path)!==row.digest)throw Error('CORRUPT_STORAGE_BLOB');
 }
 const codec=await loadSecretCodec(join(source,'encryption.key'));codec.close();
}
export async function restorePostgresSnapshot(source:string){
 const existing=await command('psql',['-X','--no-psqlrc','--tuples-only','--no-align','--set=ON_ERROR_STOP=1','--command',"SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','v','m','f','S')"]);
 if(existing.trim()!=='0')throw Error('DESTINATION_EXISTS');
 await command('pg_restore',['--exit-on-error','--single-transaction','--no-owner','--no-privileges','--dbname=',join(source,'database.pgdump')]);
}
