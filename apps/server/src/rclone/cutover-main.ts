/** Scoped operator tool. plan is read-only; prepare/activate require explicit opt-in. */
import Sqlite from 'better-sqlite3';
import {readFile,stat} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openDatabase,transaction} from '../database.ts';
import {applicationId,migrations} from '../schema.ts';
import {BlobStore} from '../storage/blobs.ts';
import {ProviderError} from '../providers/adapter.ts';
import {RcloneClient} from './client.ts';
import {mountRuntime} from './storage-worker.ts';
import {cutoverReport,prepareCutover} from './cutover.ts';
import {activateOfficeOnly} from './cutover-policy.ts';

const [workspace,command,connectionId,...flags]=process.argv.slice(2);
const usage='Usage: node cutover-main.ts ABSOLUTE_WORKSPACE plan|prepare|activate CONNECTION_ID [--exclude ABSOLUTE_JSON_FILE] [--acknowledge-rclone-race]';
let db:Sqlite.Database|undefined,timer:ReturnType<typeof setInterval>|undefined;
const controller=new AbortController(),token=randomUUID(),names=['provider-source','native-migration'];
const stop=()=>controller.abort();process.once('SIGINT',stop);process.once('SIGTERM',stop);
try{
 if(!workspace||!isAbsolute(workspace)||!['plan','prepare','activate'].includes(command)||!connectionId||!/^[-\w]{1,128}$/.test(connectionId))throw Error(usage);
 let exclusionPath:string|undefined,ack=false;
 for(let i=0;i<flags.length;i++){if(flags[i]==='--acknowledge-rclone-race'&&!ack)ack=true;else if(flags[i]==='--exclude'&&!exclusionPath&&isAbsolute(flags[i+1]??''))exclusionPath=flags[++i];else throw Error(usage);}
 if(command==='activate'&&exclusionPath)throw Error('Persist exclusions using prepare before activation.');
 if(command!=='plan'&&(process.env.YOURWIKI_NATIVE_MIGRATE!=='yes'||process.env.YOURWIKI_DRIVE_TRANSPORT!=='rclone'||!ack))throw Error('Writes require YOURWIKI_NATIVE_MIGRATE=yes, YOURWIKI_DRIVE_TRANSPORT=rclone and --acknowledge-rclone-race.');
 const path=join(workspace,'database.sqlite3');if(!(await stat(path)).isFile())throw Error('Initialized workspace required.');
 db=command==='plan'?new Sqlite(path,{readonly:true,fileMustExist:true}):openDatabase(path);
 if(db.pragma('application_id',{simple:true})!==applicationId||(db.prepare('SELECT MAX(version) n FROM schema_migrations').get() as {n:number}).n!==migrations.length)throw Error('Start the current application once to upgrade its schema before planning.');
 const row=db.prepare(`SELECT m.*,c.revision,g.actor_id FROM rclone_drive_mounts m JOIN provider_connections c ON c.id=m.connection_id JOIN google_storage_mounts g ON g.connection_id=c.id WHERE m.connection_id=? AND c.enabled=1`).get(connectionId) as Parameters<typeof mountRuntime>[0]&{revision:number;actor_id:string}|undefined;
 if(!row)throw new ProviderError('PROVIDER_CONFIG_CHANGED');
 const database=db;
 const check=()=>{
  controller.signal.throwIfAborted();
  if(!database.prepare('SELECT 1 FROM provider_connections WHERE id=? AND enabled=1 AND revision=?').get(connectionId,row.revision))throw new ProviderError('PROVIDER_CONFIG_CHANGED');
  if(command!=='plan')for(const name of names)if(!database.prepare('SELECT 1 FROM worker_slots WHERE name=? AND token=? AND lease_until>?').get(name,token,Date.now()))throw new ProviderError('LEASE_LOST');
 };
 if(command!=='plan'){
  await db.backup(join(workspace,'before-rclone-cutover-'+Date.now()+'.sqlite3'));
  transaction(db,()=>{if(database.prepare("SELECT 1 FROM worker_slots WHERE name IN ('provider-source','native-migration') AND lease_until>?").get(Date.now()))throw new ProviderError('PROVIDER_CONFLICT');for(const name of names)database.prepare('INSERT INTO worker_slots VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET token=excluded.token,lease_until=excluded.lease_until').run(name,token,Date.now()+30000);});
  timer=setInterval(()=>{try{check();for(const name of names)database.prepare('UPDATE worker_slots SET lease_until=? WHERE name=? AND token=?').run(Date.now()+30000,name,token);}catch{controller.abort();}},10000);
 }
 const scope={signal:controller.signal,check},client=new RcloneClient(mountRuntime(row)),entries=await client.list(scope);
 if(client.hasAmbiguousPaths)throw new ProviderError('PROVIDER_CONFLICT');
 let exclude:readonly string[]|undefined;
 if(exclusionPath){const file=await stat(exclusionPath);if(!file.isFile()||file.size>4*1024**2)throw new ProviderError('PROVIDER_INVALID_REFERENCE');const value=JSON.parse(await readFile(exclusionPath,'utf8'));if(!Array.isArray(value))throw new ProviderError('PROVIDER_INVALID_REFERENCE');exclude=value;}
 let report=cutoverReport(db,connectionId,entries,exclude);
 if(command==='prepare'){
  const store=await BlobStore.open(join(workspace,'storage'));report=await prepareCutover(db,store,connectionId,client,scope,entries,exclude);
  database.prepare("INSERT INTO administration_audit(actor_id,action,target,created_at) VALUES(?,'rclone.cutover.prepare',?,?)").run(row.actor_id,connectionId,Date.now());
 }
 if(command==='activate'){
  if(!report.canActivate)throw new ProviderError('PROVIDER_CONFLICT');
  transaction(db,()=>{check();for(const name of names)database.prepare('DELETE FROM worker_slots WHERE name=? AND token=?').run(name,token);activateOfficeOnly(database,connectionId);database.prepare("INSERT INTO administration_audit(actor_id,action,target,created_at) VALUES(?,'rclone.cutover.activate',?,?)").run(row.actor_id,connectionId,Date.now());});
  report={...report,officeOnly:true};
 }
 console.info(JSON.stringify({command,...report,originalsPreserved:true,atomicExternalWrites:false},null,2));
}catch(error){console.error(JSON.stringify({code:error instanceof ProviderError?error.code:error instanceof Error&&[usage,'Persist exclusions using prepare before activation.','Writes require YOURWIKI_NATIVE_MIGRATE=yes, YOURWIKI_DRIVE_TRANSPORT=rclone and --acknowledge-rclone-race.','Initialized workspace required.','Start the current application once to upgrade its schema before planning.'].includes(error.message)?error.message:'CUTOVER_FAILED'}));process.exitCode=1;}
finally{if(timer)clearInterval(timer);controller.abort();if(db){if(command!=='plan')for(const name of names)db.prepare('DELETE FROM worker_slots WHERE name=? AND token=?').run(name,token);db.close();}process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);}
