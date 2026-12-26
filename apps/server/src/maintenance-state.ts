// SQLite's OS file locks are released even if the owning process exits.
// These coordination files live beside the workspace and are never restored from backups.
import {DatabaseSync} from 'node:sqlite';
import {closeSync,existsSync,mkdirSync,openSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {AsyncLocalStorage} from 'node:async_hooks';
import {setTimeout as delay} from 'node:timers/promises';

const held = new AsyncLocalStorage<{workspace:string;active:boolean}>();
const busy = (error:unknown) => typeof error === 'object' && error !== null && 'errcode' in error &&
  (Number(error.errcode) & 255) === 5;
function directory(workspace:string) {
  const dir=resolve(workspace)+'.maintenance';
  mkdirSync(dir,{recursive:true,mode:0o700});
  return dir;
}
function lock(dir:string,name:string,mode:'read'|'intent'|'exclusive') {
  const db=new DatabaseSync(join(dir,name));
  try {
    db.exec(mode==='read'?'BEGIN; SELECT count(*) FROM sqlite_schema':mode==='intent'?'BEGIN IMMEDIATE':'BEGIN EXCLUSIVE');
    return ()=>db.close();
  } catch(error) {
    db.close();
    if(busy(error))return null;
    throw error;
  }
}
/** Nonblocking per-operation claim. It holds no business data and the OS releases it on exit. */
export function tryClaimLocalOperation(directory:string):(()=>void)|null {
 try{return lock(directory,'direct-operation.sqlite','exclusive');}
 catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT'||!existsSync(directory))return null;throw error;}
}
function backupActive(dir:string) {
  const release=lock(dir,'intent.sqlite','read');
  if(!release)return true;
  release();
  return false;
}
export function maintenanceState(workspace:string) {
  const dir=directory(workspace);
  const manual=existsSync(join(dir,'manual'));
  const backup=backupActive(dir);
  return {manual,backup,active:manual||backup};
}
export function setManualMaintenance(workspace:string,enabled:boolean) {
  const marker=join(directory(workspace),'manual');
  if(enabled)closeSync(openSync(marker,'a',0o600));
  else rmSync(marker,{force:true});
}
export function tryEnterWorkspace(workspace:string):(()=>void|Promise<unknown>)|null {
  const dir=directory(workspace);
  if(existsSync(join(dir,'manual')))return null;
  const release=lock(dir,'operations.sqlite','read');
  if(!release)return null;
  try {
    if(!existsSync(join(dir,'manual'))&&!backupActive(dir))return release;
  } catch(error){release();throw error;}
  release();
  return null;
}
// Allow the admin recovery UI to initialize in manual mode, but never mutate
// the workspace as part of web startup during an automatic snapshot.
export async function enterWorkspaceStartup(workspace:string):Promise<()=>void|Promise<unknown>> {
  const dir=directory(workspace);
  for(;;){
    const release=lock(dir,'operations.sqlite','read');
    if(release){
      try{if(!backupActive(dir))return release;}catch(error){release();throw error;}
      release();
    }
    await delay(100);
  }
}
export async function withBackupPause<T>(workspace:string,work:()=>Promise<T>,timeoutMs=30_000):Promise<T> {
  const key=resolve(workspace),parent=held.getStore();
  if(parent?.active&&parent.workspace===key)return (await work());
  const dir=directory(key);
  const finish=lock(dir,'intent.sqlite','exclusive');
  if(!finish)throw Error('MAINTENANCE_BUSY');
  const scope={workspace:key,active:true};
  try {
    const until=Date.now()+timeoutMs;
    for(;;){
      const release=lock(dir,'operations.sqlite','exclusive');
      if(release){
        try{return await held.run(scope,work);}finally{scope.active=false;release();}
      }
      if(Date.now()>=until)throw Error('MAINTENANCE_BUSY');
      await delay(50);
    }
  }finally{finish();}
}
