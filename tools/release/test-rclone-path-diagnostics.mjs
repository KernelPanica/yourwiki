import test from 'node:test';
import assert from 'node:assert/strict';
import {RcloneClient} from '../../apps/server/src/rclone/client.ts';

const scope={check(){}};
const entry=(Path,ID,IsDir=false)=>({Path,Name:Path.split('/').at(-1),ID,IsDir,Size:0,MimeType:IsDir?'inode/directory':'text/plain',ModTime:'2026-12-16T00:00:00Z',Hashes:{md5:'d41d8cd98f00b204e9800998ecf8427e'}});
async function scan(rows){
 const warnings=[],commands=[],client={directories:new Map(),async command(args){commands.push(args);return JSON.stringify(rows);}};
 const warn=console.warn;
 console.warn=value=>warnings.push(JSON.parse(value));
 try{return {client,commands,warnings,safe:await RcloneClient.prototype.list.call(client,scope)};}
 finally{console.warn=warn;}
}
function warning(stats){return {rcloneCatalogueWarning:'AMBIGUOUS_PATHS',...stats};}

test('duplicate folder names report conflicting paths and descendants without exposing names or IDs',async()=>{
 const rows=[entry('Private folder','id-1',true),entry('Private folder','id-2',true),entry('Private folder/secret.txt','id-3'),entry('Private folder extra/safe.txt','id-4'),entry('Okay.txt','id-5')];
 const result=await scan(rows);
 assert.deepEqual(result.safe,[rows[3],rows[4]]);
 assert.deepEqual([...result.client.directories],[]);
 assert.deepEqual(result.warnings,[warning({paths:1,omitted:3,duplicatePaths:1,duplicateIds:0,conflictingPaths:1,aliasedIds:0,blockedDirectories:1,descendantsOmitted:1})]);
 for(const path of ['Private folder','Private folder/secret.txt','Private folder/new.txt']){
  await assert.rejects(RcloneClient.prototype.stat.call(result.client,path,scope),{code:'PROVIDER_CONFLICT'});
  await assert.rejects(RcloneClient.prototype.refresh.call(result.client,path,scope),{code:'PROVIDER_CONFLICT'});
  await assert.rejects(RcloneClient.prototype.exportNative.call(result.client,path,1024,scope).next(),{code:'PROVIDER_CONFLICT'});
  await assert.rejects(RcloneClient.prototype.upload.call(result.client,'/tmp/unused',path,scope),{code:'PROVIDER_CONFLICT'});
  await assert.rejects(RcloneClient.prototype.mkdir.call(result.client,path,scope),{code:'PROVIDER_CONFLICT'});
 }
 assert.equal(result.commands.length,1);
});

test('one ID on multiple paths remains quarantined and is diagnosed separately',async()=>{
 const rows=[entry('First','same-id',true),entry('Second','same-id',true),entry('Second/child.txt','child-id'),entry('Okay.txt','okay-id')];
 const result=await scan(rows);
 assert.deepEqual(result.safe,[rows[3]]);
 assert.deepEqual(result.warnings,[warning({paths:2,omitted:3,duplicatePaths:0,duplicateIds:1,conflictingPaths:0,aliasedIds:1,blockedDirectories:2,descendantsOmitted:1})]);
});

test('repeated identical rows retain the existing quarantine without implying distinct Drive objects',async()=>{
 const file=entry('Repeated.txt','repeated-id'),okay=entry('Okay.txt','okay-id');
 const result=await scan([file,{...file},okay]);
 assert.deepEqual(result.safe,[okay]);
 assert.deepEqual(result.warnings,[warning({paths:1,omitted:2,duplicatePaths:1,duplicateIds:1,conflictingPaths:0,aliasedIds:0,blockedDirectories:0,descendantsOmitted:0})]);
});

test('native export and binary path collision retain both objects in quarantine',async()=>{
 const native={...entry('Report.docx','native-id'),Name:'Report',Size:-1,MimeType:'application/vnd.google-apps.document',Hashes:{}};
 const result=await scan([native,entry('Report.docx','binary-id')]);
 assert.deepEqual(result.safe,[]);
 assert.deepEqual(result.warnings,[warning({paths:1,omitted:2,duplicatePaths:1,duplicateIds:0,conflictingPaths:1,aliasedIds:0,blockedDirectories:0,descendantsOmitted:0})]);
});

test('unambiguous catalogue keeps directory mappings and emits no ambiguity warning',async()=>{
 const rows=[entry('Folder','folder-id',true),entry('Folder/file.txt','file-id')];
 const result=await scan(rows);
 assert.deepEqual(result.safe,rows);
 assert.deepEqual([...result.client.directories],[['Folder','folder-id']]);
 assert.deepEqual(result.warnings,[]);
});

test('binary duplicates select newest by time, then stable ID, and keep path writes blocked',async()=>{
 const old=entry('81.gif','A'),recent={...old,ID:'C',ModTime:'2026-12-17T00:00:00Z'},tie={...recent,ID:'B'};
 for(const rows of [[old,recent,tie],[tie,recent,old]]){
  const result=await scan(rows);
  assert.deepEqual(result.safe,[{...tie,ShadowedIds:['C','A']}]);
  assert.deepEqual(result.warnings,[]);
  await assert.rejects(RcloneClient.prototype.upload.call(result.client,'/tmp/unused','81.gif',scope),{code:'PROVIDER_CONFLICT'});
 }
});
