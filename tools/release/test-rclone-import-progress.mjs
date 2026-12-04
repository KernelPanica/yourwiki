import test from 'node:test';import assert from 'node:assert/strict';import {pendingRcloneImports,rcloneImportTurn} from '../../apps/server/src/rclone/storage-worker.ts';
const entry=(n)=>({ID:'file'+n,Path:'doc'+n+'.docx',Name:'doc'+n+'.docx',Size:10,IsDir:false,MimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',Hashes:{md5:'a'.repeat(32)},ModTime:'2026-11-13T00:00:00Z'});
test('imports continue beyond the first thousand already bound Office files',()=>{const entries=Array.from({length:1100},(_,n)=>entry(n)),bound=new Set(entries.slice(0,1000).map(e=>e.ID));const batch=pendingRcloneImports(entries,e=>bound.has(e.ID),new Map(),0);assert.equal(batch.length,25);assert.equal(batch[0].ID,'file1000');});
test('a failing file backs off without blocking other pending documents',()=>{const entries=[entry(0),entry(1)],retry=new Map([['file0',1000]]);assert.deepEqual(pendingRcloneImports(entries,()=>false,retry,100).map(e=>e.ID),['file1']);assert.equal(pendingRcloneImports(entries,()=>false,retry,1001).length,2);});
test('a newly created Office file enters the next batch ahead of the old native backlog',()=>{
 const old=Array.from({length:100},(_,n)=>({...entry(n),Size:-1,MimeType:'application/vnd.google-apps.document',Hashes:{}})),recent={...entry('new'),Name:'New.docx',Size:10,MimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',Hashes:{md5:'a'.repeat(32)},ModTime:'2026-11-14T00:00:00Z'};
 assert.equal(pendingRcloneImports([...old,recent],()=>false,new Map(),0)[0].ID,recent.ID);
 assert.deepEqual(pendingRcloneImports(old,()=>false,new Map(),0),[]);
});
test('a slow verified import finishes and yields the turn before starting the rest of the batch',async()=>{
 let elapsed=0;const attempted=[],completed=[];
 for(const value of rcloneImportTurn([1,2,3],()=>elapsed)){attempted.push(value);await Promise.resolve();elapsed+=6000;completed.push(value);}
 assert.deepEqual(attempted,[1]);assert.deepEqual(completed,[1]);
});
test('fast imports use the bounded batch and an exact budget boundary yields before another import',()=>{
 let elapsed=0;const attempted=[];
 for(const value of rcloneImportTurn([1,2,3],()=>elapsed)){attempted.push(value);elapsed+=2500;}
 assert.deepEqual(attempted,[1,2]);assert.deepEqual([...rcloneImportTurn([1,2,3],()=>0)],[1,2,3]);
});
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {RcloneClient,rcloneEntry} from '../../apps/server/src/rclone/client.ts';
test('native export addresses the known parent ID instead of resolving the whole Drive path',async()=>{const root=await mkdtemp(join(tmpdir(),'wiki-native-parent-'));try{const binary=join(root,'rclone'),args=join(root,'args');await writeFile(binary,`#!/bin/sh\nprintf '%s\\n' "$@" > '${args}'\nprintf 'PKexport'\n`,{mode:0o700});const client={runtime:{binary,config:join(root,'config')},directories:new Map([['Deep/Folder','parent-id']]),check(){}};for await(const _ of RcloneClient.prototype.exportNative.call(client,'Deep/Folder/Test.docx',100,{check(){}})){}const recorded=(await readFile(args,'utf8')).split('\n');assert.deepEqual(recorded.slice(0,4),['cat','drive:Test.docx','--drive-root-folder-id','parent-id']);}finally{await rm(root,{recursive:true,force:true});}});

test('ordinary discovery skips native Google types even when filenames have Office extensions',()=>{
 const entries=['document','spreadsheet','presentation','drawing'].map((type,index)=>({
  ...entry(index),MimeType:'application/vnd.google-apps.'+type
 }));
 const office=entry('office');
 assert.deepEqual(pendingRcloneImports([...entries,office],()=>false,new Map(),0).map(e=>e.ID),[office.ID]);
});

test('rclone Office export metadata retains native identity and is excluded from automatic discovery',()=>{
 const exported=rcloneEntry({
  ...entry('native'),Size:-1,Metadata:{'content-type':'application/vnd.google-apps.document'}
 });
 assert.equal(exported.MimeType,'application/vnd.google-apps.document');
 assert.deepEqual(pendingRcloneImports([exported],()=>false,new Map(),0),[]);
});
