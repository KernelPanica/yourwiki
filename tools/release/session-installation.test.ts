import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, cp, readFile, access, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {openDatabase} from '../../apps/server/src/database.ts';

test('session specialization removes unselected source and rejects unknown drivers',async()=>{
 for(const type of ['integrated','redis']){
  const root=await mkdtemp(join(tmpdir(),'wiki-session-profile-'));
  try{
   const auth=join(root,'apps/server/src/auth');await mkdir(auth,{recursive:true});
   await cp(new URL('../../apps/server/src/auth/session-stores/',import.meta.url),join(auth,'session-stores'),{recursive:true});
   execFileSync(process.execPath,[new URL('../install-sessions.mjs',import.meta.url).pathname,'--root',root,'--type',type]);
   assert.match(await readFile(join(auth,'installed-session-store.ts'),'utf8'),new RegExp('/'+type+'.ts'));
   await assert.rejects(access(join(auth,'session-stores',type==='redis'?'integrated.ts':'redis.ts')));
   if(type==='integrated')await assert.rejects(access(join(auth,'session-stores/redis-worker.mjs')));
   assert.throws(()=>execFileSync(process.execPath,[new URL('../install-sessions.mjs',import.meta.url).pathname,'--root',root,'--type','unknown'],{stdio:'pipe'}));
  }finally{await rm(root,{recursive:true,force:true});}
 }
});
test('PostgreSQL requires its connection URL before opening any database',async ()=>{
 const previous=process.env.YOURWIKI_DATABASE_TYPE;
 try{process.env.YOURWIKI_DATABASE_TYPE='postgres';await assert.rejects(async ()=>(await openDatabase(':memory:')),/PostgreSQL URL is required/);}
 finally{if(previous===undefined)delete process.env.YOURWIKI_DATABASE_TYPE;else process.env.YOURWIKI_DATABASE_TYPE=previous;}
});
test('runtime cannot switch an integrated image to Redis sessions',async ()=>{
 const previous=process.env.YOURWIKI_SESSION_TYPE;
 try{process.env.YOURWIKI_SESSION_TYPE='redis';await assert.rejects(async ()=>(await openDatabase(':memory:')),/differs from the installed image/);}
 finally{if(previous===undefined)delete process.env.YOURWIKI_SESSION_TYPE;else process.env.YOURWIKI_SESSION_TYPE=previous;}
});
