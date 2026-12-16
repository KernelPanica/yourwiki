import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {openNetworkStorage} from '../../apps/server/src/providers/network-adapter.ts';
process.env.YOURWIKI_NETWORK_TRANSPORT=process.argv[2]||'/tmp/yourwiki-network';
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const expected=bytes=>({digest:createHash('sha256').update(bytes).digest('hex'),size:bytes.length});
const bytes=Buffer.from('Original binary\0bytes\nКириллица'),updated=Buffer.from('Replaced without Python\0\n');
for(const protocol of ['sftp','smb']){
 const name='wiki-native-'+protocol+'-'+process.pid;let storage;
 try{
  if(protocol==='sftp')docker('run','--pull','never','--rm','-d','--name',name,'-p','127.0.0.1::22','atmoz/sftp:alpine','wiki:IntegrationPassword123:::upload');
  else docker('run','--pull','never','--rm','-d','--name',name,'-p','127.0.0.1::445','--tmpfs','/shares/docs:mode=0777','-e','ACCOUNT_wiki=IntegrationPassword123','-e','SAMBA_GLOBAL_STANZA=server min protocol = SMB2_02; server signing = mandatory; follow symlinks = no','-e','SAMBA_VOLUME_CONFIG_docs=[docs]; path=/shares/docs; valid users=wiki; guest ok=no; read only=no; force user=root; follow symlinks=no','ghcr.io/servercontainers/samba:smbd-only-latest');
  let config;
  for(let attempt=0;attempt<30;attempt++){
   try{
    const port=Number(docker('port',name,protocol==='sftp'?'22/tcp':'445/tcp').split(':').at(-1));
    const host_key=protocol==='sftp'?docker('exec',name,'cat','/etc/ssh/ssh_host_ed25519_key.pub'):undefined;
    config={host:'127.0.0.1',port,username:'wiki',password:'IntegrationPassword123',...(protocol==='sftp'?{host_key,root:'/upload'}:{share:'docs'})};
    storage=await openNetworkStorage(protocol,config);break;
   }catch(error){if(attempt===29)throw new Error(protocol+' native probe failed',{cause:error});await new Promise(r=>setTimeout(r,200));}
  }
  const check=()=>{},reference='original.bin';assert.deepEqual(await storage.list('',{check}),[]);
  const first=await storage.create({reference,operationId:randomUUID(),target:expected(bytes),source:(async function*(){yield bytes;})(),check});assert.equal(first.digest,expected(bytes).digest);
  const read=await storage.read(reference,{check}),chunks=[];for await(const chunk of read.bytes)chunks.push(chunk);assert.deepEqual(Buffer.concat(chunks),bytes);
  const replacement=await storage.replace({reference,operationId:randomUUID(),baseline:read.fingerprint,target:expected(updated),source:(async function*(){yield updated;})(),check});assert.equal(replacement.digest,expected(updated).digest);
  await assert.rejects(storage.replace({reference,operationId:randomUUID(),baseline:read.fingerprint,target:expected(bytes),source:(async function*(){yield bytes;})(),check}),e=>e.code==='PROVIDER_CONFLICT');
  await assert.rejects(storage.create({reference,operationId:randomUUID(),target:expected(bytes),source:(async function*(){yield bytes;})(),check}),e=>e.code==='PROVIDER_CONFLICT');
  const root=protocol==='sftp'?'/home/wiki/upload':'/shares/docs';docker('exec',name,'mkdir',root+'/nested');docker('exec',name,'chmod','0777',root+'/nested');
  await storage.create({reference:'nested/child.bin',operationId:randomUUID(),target:expected(bytes),source:(async function*(){yield bytes;})(),check});assert.equal((await storage.list('nested',{check}))[0].reference,'nested/child.bin');
  docker('exec',name,'ln','-s','original.bin',root+'/alias.bin');
  if(protocol==='sftp'){await assert.rejects(storage.read('alias.bin',{check}));assert(!(await storage.list('',{check})).some(row=>row.reference==='alias.bin'));}
  else {const settings=docker('exec',name,'testparm','-s');assert.match(settings,/server signing = required/i);assert.match(settings,/follow symlinks = No/i);console.log('SMB fixture limitation: Unix symlink target exposed as regular metadata; no Windows reparse fixture.');}
  docker('exec',name,'rm',root+'/alias.bin');
  await assert.rejects(storage.read('../escape',{check}),e=>e.code==='PROVIDER_INVALID_REFERENCE');
  const id=randomUUID();docker('exec',name,'touch',root+'/.yourwiki-delivery-'+id);await storage.retire({reference:'original.bin',operationId:id});assert(!(await storage.list('',{check})).some(row=>row.name.startsWith('.yourwiki-delivery-')));
  const small=await openNetworkStorage(protocol,config,2);try{await assert.rejects(small.read(reference,{check}),e=>e.code==='PROVIDER_EXPORT_LIMIT');}finally{await small.close();}
  if(protocol==='sftp')await assert.rejects(openNetworkStorage(protocol,{...config,host_key:'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'}));
  console.log(protocol+': signed/pinned live probe, list, exact read/create, nested rename, replace, conflicts, path checks, byte limit and retire PASS');
 }finally{await storage?.close();try{docker('rm','-fv',name);}catch{}}
}
