import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {openDatabase,documentSaveTransaction,catalogMetadataTransaction,transaction} from '../src/database.ts';
import {DocumentService} from '../src/documents.ts';
import {Administration} from '../src/administration/service.ts';
import {JobQueue,type ClaimedJob} from '../src/jobs.ts';
import type {PreviewManifest} from '../src/preview-manifest.ts';
import {BlobStore} from '../src/storage/blobs.ts';

const bytes=(text:string)=>(async function*(){yield Buffer.from(text);})();
const deadline=async<T>(promise:Promise<T>)=>{
 let timer:ReturnType<typeof setTimeout>;
 try{return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Contention test deadline')),3000);})]);}
 finally{clearTimeout(timer!);}
};
test('real metadata writers overlap independent saves; catalog ACL queue remains fair and exclusive',
 {skip:!process.env.TEST_POSTGRES_SUITE_URL,timeout:30000},async t=>{
 const {Client}=createRequire(new URL('../../../tools/postgres/package.json',import.meta.url))('pg');
 const url=new URL(process.env.TEST_POSTGRES_SUITE_URL!);
 assert.equal(url.hostname,'127.0.0.1');
 const admin=new Client({connectionString:url.href});await admin.connect();
 const name='wiki_contention_'+randomUUID().replaceAll('-','');
 const oldType=process.env.YOURWIKI_DATABASE_TYPE,oldUrl=process.env.YOURWIKI_DATABASE_URL;
 let cleanupDb:(()=>Promise<void>)|undefined, cleanupRoot:string|undefined,created=false;
 t.after(async()=>{
  if(oldType===undefined)delete process.env.YOURWIKI_DATABASE_TYPE;else process.env.YOURWIKI_DATABASE_TYPE=oldType;
  if(oldUrl===undefined)delete process.env.YOURWIKI_DATABASE_URL;else process.env.YOURWIKI_DATABASE_URL=oldUrl;
  try {await cleanupDb?.();}
  finally {
   try {if(created)await admin.query('DROP DATABASE '+name+' WITH (FORCE)');}
   finally {await admin.end();if(cleanupRoot)await rm(cleanupRoot,{recursive:true,force:true});}
  }
 });
 await admin.query('CREATE DATABASE '+name);created=true;url.pathname='/'+name;
 process.env.YOURWIKI_DATABASE_TYPE='postgres';process.env.YOURWIKI_DATABASE_URL=url.href;
 const root=cleanupRoot=await mkdtemp('/tmp/wiki-contention-');
 const db=await openDatabase(':memory:');
 cleanupDb=async()=>{await db.close();};
 const owner=randomUUID(),actor=randomUUID(),group=randomUUID();
 await db.prepare("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES(?,?,'Owner','!','member'),(?,?,'Admin','!','giga')").run(owner,owner,actor,actor);
 await db.prepare('INSERT INTO groups(id,name) VALUES(?,?)').run(group,group);
 await db.prepare('INSERT INTO memberships(user_id,group_id) VALUES(?,?)').run(owner,group);
 const store=await BlobStore.open(root),service=new DocumentService(db,store),administration=new Administration(db);
 const create={userId:owner,groupId:group,parentId:null,title:'Same.md',format:'md',localOnly:true};
 const a=(await service.create(create,bytes('a'))).documentId,b=(await service.create(create,bytes('b'))).documentId;
 const queue=new JobQueue(db);
 const claimFor=async(id:string)=>{
  for(let n=0;n<20;n++){
   const claim=await queue.claim();assert.ok(claim);
   if(claim.id===id)return claim;
  }
  throw Error('Expected preview claim');
 };
 const manifestFor=async(claim:ClaimedJob):Promise<PreviewManifest>=>{
  const source=await db.prepare('SELECT digest,size FROM document_versions WHERE document_id=? AND revision=?').get(claim.payload.documentId,claim.payload.revision);
  return {schemaVersion:1,documentId:String(claim.payload.documentId),revision:Number(claim.payload.revision),sourceDigest:source.digest,
   converterVersion:String(claim.payload.converterVersion),kind:'file',primary:'render.txt',artifacts:[{...source,name:'render.txt',mimeType:'text/plain'}]};
 };
 const staleClaim=await claimFor((await db.prepare('SELECT preview_job_id FROM documents WHERE id=?').get(b)).preview_job_id);
 const staleManifest=await manifestFor(staleClaim);
 await catalogMetadataTransaction(db,async()=>{
  await assert.rejects(documentSaveTransaction(db,a,async()=>{}),/different scoped catalog transaction/);
 });
 const ready=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 const held=documentSaveTransaction(db,a,async()=>{
  await assert.rejects(administration.group(actor,group,{name:'unsafe nested'}),/cannot join a document transaction/);
  await assert.rejects(documentSaveTransaction(db,b,async()=>{}),/different scoped catalog transaction/);
  ready.resolve();await release.promise;
 });
 await ready.promise;
 let sameEntered=false;
 const same=service.rename(owner,a,'A.md','Same.md').then(()=>{sameEntered=true;});
 try{
  await deadline(Promise.all([
   service.rename(owner,b,'B.md','Same.md'),
   service.requestPreview(owner,b),
   administration.group(actor,group,{name:'Renamed group'}),
   service.save({...create,documentId:b,baseRevision:1},bytes('b2')),
  ]));
  assert.equal(await deadline(service.publish(staleClaim,staleManifest)),'superseded');
  assert.equal((await db.prepare('SELECT published_revision FROM documents WHERE id=?').get(b)).published_revision,null);
  assert.equal(sameEntered,false);
 }finally{release.resolve();await held;await same;}
 assert.equal((await service.getAvailable(owner,a))?.title,'A.md');
 assert.equal((await service.getAvailable(owner,b))?.title,'B.md');
 assert.equal((await db.prepare('SELECT local_revision FROM documents WHERE id=?').get(b)).local_revision,2);
 const currentClaim=await claimFor((await db.prepare('SELECT preview_job_id FROM documents WHERE id=?').get(b)).preview_job_id);
 const currentManifest=await manifestFor(currentClaim);
 const publishReady=Promise.withResolvers<void>(),publishRelease=Promise.withResolvers<void>();
 const publishHeld=documentSaveTransaction(db,a,async()=>{publishReady.resolve();await publishRelease.promise;});await publishReady.promise;
 try{assert.equal(await deadline(service.publish(currentClaim,currentManifest)),'published');}
 finally{publishRelease.resolve();await publishHeld;}
 assert.equal((await service.getPublished(owner,b))?.revision,2);
 // One name uniqueness domain protects independent groups racing for the same name.
 const groups=await Promise.all([administration.group(actor,undefined,{name:'one'}),administration.group(actor,undefined,{name:'two'})]);
 const collision=await Promise.allSettled(groups.map(g=>administration.group(actor,g.id,{name:'collision'})));
 assert.equal(collision.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(collision.filter(r=>r.status==='rejected').length,1);
 const rename=await Promise.allSettled([service.rename(owner,a,'first.md','A.md'),service.rename(owner,a,'second.md','A.md')]);
 assert.equal(rename.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(rename.filter(r=>r.status==='rejected').length,1);
 // Observe an actual queued exclusive catalog lock, then queue later readers.
 const active=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();
 const first=documentSaveTransaction(db,a,async()=>{active.resolve();await finish.promise;});await active.promise;
 const order:string[]=[];
 const broad=transaction(db,async()=>{
  order.push('catalog');
  await db.prepare('UPDATE resources SET user_policies=? WHERE id=?').run(JSON.stringify({[owner]:{read:true,write:false}}),b);
 });
 const end=Date.now()+3000;
 while(true){
  const result=await admin.query("SELECT 1 FROM pg_locks l JOIN pg_database d ON d.oid=l.database WHERE d.datname=$1 AND l.locktype='advisory' AND l.mode='ExclusiveLock' AND NOT l.granted",[name]);
  if(result.rowCount)break;
  assert.ok(Date.now()<end,'exclusive catalog writer queued');await delay(5);
 }
 const later=documentSaveTransaction(db,b,async()=>{order.push('later');});
 const denied=service.save({...create,documentId:b,baseRevision:2},bytes('denied'));
 // Attach failure handler immediately, while retaining the outcome for assertions.
 const denial=assert.rejects(denied,e=>(e as {code?:string}).code==='ACCESS_DENIED');
 finish.resolve();await deadline(Promise.all([first,broad,later,denial]));
 assert.deepEqual(order,['catalog','later']);
 assert.equal((await db.prepare('SELECT local_revision FROM documents WHERE id=?').get(b)).local_revision,2);
 assert.equal((await db.prepare('SELECT count(*) AS n FROM document_versions WHERE document_id=?').get(b)).n,2);
});
