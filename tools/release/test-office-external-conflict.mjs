import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../../apps/server/src/database.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {DocumentService} from '../../apps/server/src/documents.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {bindExistingSource} from '../../apps/server/src/providers/source-bindings.ts';
import {DeliveryAttempts} from '../../apps/server/src/providers/delivery-attempts.ts';
import {JobQueue} from '../../apps/server/src/jobs.ts';
import {hasIncomingSourceConflict} from '../../apps/server/src/providers/source-conflict.ts';
import {OfficeSessions} from '../../apps/server/src/office/sessions.ts';
import {OfficeBridge} from '../../apps/web/src/office-bridge.ts';
import {officePresentation} from '../../apps/web/src/office-presentation.ts';
import {DeliveryWorker} from '../../apps/server/src/providers/delivery-worker.ts';
import {ProviderError} from '../../apps/server/src/providers/adapter.ts';
import {OfficeConnection} from '../../apps/web/src/office-connection.ts';
import {OfficeIngress} from '../../apps/server/src/office/ingress.ts';
import {OfficeSaves} from '../../apps/server/src/office/saves.ts';
const bytes=async function*(value){yield Buffer.from(value);};

test('current-baseline outgoing conflict immediately fences Office without waiting for an incoming read',async t=>{
 const root=await mkdtemp(join(tmpdir(),'wiki-office-conflict-')),db=(await openDatabase(':memory:'));
 t.after(async()=>{(await db.close());await rm(root,{recursive:true,force:true});});
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash) VALUES('u','u','User','!');INSERT INTO groups(id,name) VALUES('g','Group');INSERT INTO memberships VALUES('u','g');INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at) VALUES('drive','google','Drive','encrypted',1,1)"));
 const store=await BlobStore.open(root),docs=new DocumentService(db,store),doc=await docs.create({localOnly:true,userId:'u',title:'Document.md',format:'md',parentId:null,groupId:'g'},bytes('base'));
 (await bindExistingSource(db,{documentId:doc.documentId,connectionId:'drive',reference:'remote-id',fingerprint:'baseline',confirmedRevision:1,confirmedDigest:doc.blob.digest,confirmedSize:doc.blob.size,now:Date.now()}));
 const saved=await docs.save({userId:'u',documentId:doc.documentId,baseRevision:1},bytes('local edits'));
 const browser=(await createSession(db,'u')),office=new OfficeSessions(db),opened=(await office.open(browser.token,doc.documentId));
 const queue=new JobQueue(db),job=(await queue.claim(Date.now(),30000,'provider.deliver')),attempts=new DeliveryAttempts(db),attempt=(await attempts.acquire(job));
 assert.equal((await office.status(browser.token,opened.sessionId,opened.token)).changed,false);
 (await attempts.settle(attempt,'conflict','PROVIDER_CONFLICT'));
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM provider_ingress_snapshots').get()).n,0);
 assert.equal((await hasIncomingSourceConflict(db,doc.documentId)),true);
 const status=(await office.status(browser.token,opened.sessionId,opened.token));
 assert.equal(status.changed,true);assert.equal(status.write,false);assert.equal(status.errorCode,'CONFLICT');
 await assert.rejects(async ()=>(await office.open(browser.token,doc.documentId)),{code:'CONFLICT'});
 assert.equal((await db.prepare('SELECT local_revision FROM documents WHERE id=?').get(doc.documentId)).local_revision,2);
 assert.equal(await store.verify(doc.blob),true);assert.equal(await store.verify(saved.blob),true);
 // Historical failures from an older connection revision or accepted baseline cannot fence new work.
 (await db.prepare('UPDATE provider_connections SET revision=revision+1 WHERE id=?').run('drive'));
 assert.equal((await hasIncomingSourceConflict(db,doc.documentId)),false);
 (await db.prepare('UPDATE provider_connections SET revision=revision-1 WHERE id=?').run('drive'));
 (await db.prepare('UPDATE provider_source_bindings SET fingerprint=? WHERE document_id=?').run('new-baseline',doc.documentId));
 assert.equal((await hasIncomingSourceConflict(db,doc.documentId)),false);
});

test('OnlyOffice edit notifications cannot clear the external conflict warning',()=>{
 const frame={postMessage(){}},bridge=new OfficeBridge({engine:'onlyoffice',origin:'https://office.example',frame,write:true,exportAllowed:true,exportFormat:'docx'});
 const receive=(MessageId,Values={})=>bridge.receive({source:frame,origin:'https://office.example',data:{MessageId,Values}});
 receive('App_LoadingStatus',{Status:'Document_Loaded'});bridge.saveFailed('CONFLICT');receive('Edit_Notification');
 const state=bridge.snapshot();assert.equal(state.phase,'conflict');assert.equal(state.needsRecovery,true);assert.equal(state.errorCode,'CONFLICT');
 assert.equal(officePresentation({phase:'open'},state).status,'stopped');
});

for(const divergence of [true,false])test(`${divergence?'a proven postflight divergence':'a lost upload acknowledgement'} stays unknown until read-back, ${divergence?'fencing Office immediately':'without inventing an external edit'}`,async t=>{
 const root=await mkdtemp(join(tmpdir(),'wiki-office-unknown-')),db=(await openDatabase(':memory:'));let now=Date.now();
 t.after(async()=>{(await db.close());await rm(root,{recursive:true,force:true});});
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash) VALUES('u','u','User','!');INSERT INTO groups(id,name) VALUES('g','Group');INSERT INTO memberships VALUES('u','g');INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at) VALUES('drive','google','Drive','encrypted',1,1)"));
 const store=await BlobStore.open(root),docs=new DocumentService(db,store),doc=await docs.create({localOnly:true,userId:'u',title:'Document.md',format:'md',parentId:null,groupId:'g'},bytes('base'));
 (await bindExistingSource(db,{documentId:doc.documentId,connectionId:'drive',reference:'remote-id',fingerprint:'baseline',confirmedRevision:1,confirmedDigest:doc.blob.digest,confirmedSize:doc.blob.size,now}));
 const saved=await docs.save({userId:'u',documentId:doc.documentId,baseRevision:1},bytes('local edits'));
 now=Date.now();const browser=(await createSession(db,'u')),office=new OfficeSessions(db,{clock:()=>now}),opened=(await office.open(browser.token,doc.documentId));(await office.lock(opened.sessionId,opened.token,'LOCK','live-lock'));
 let uploads=0,reads=0,retired=0;
 const adapter={async replace(){uploads++;throw new ProviderError(divergence?'PROVIDER_CONFLICT':'PROVIDER_UNAVAILABLE','unknown');},async retire(){retired++;},async read(){reads++;if(divergence&&reads===1)throw new ProviderError('PROVIDER_UNAVAILABLE');return {fingerprint:'postflight',size:saved.blob.size,bytes:bytes('local edits')};},async close(){}};
 const vault={belongsToDatabase:value=>value===db,forAttempt:()=>({provider:'google',reference:'remote-id',config:{}})};
 const worker=new DeliveryWorker(db,store,vault,async()=>adapter,{clock:()=>now});
 const frame={postMessage(){}},client=new OfficeConnection({documentId:doc.documentId,csrf:'test',language:'en',format:'docx',now:()=>now,statusMs:60000,request:async url=>url.includes('office-opening')?{engine:'onlyoffice',sessionId:opened.sessionId,accessToken:opened.token,expiresAt:opened.expiresAt,write:true,export:true,actionUrl:`https://office.example/hosting/wopi/word/edit?WOPISrc=${encodeURIComponent(`https://wiki.example/wopi/files/${opened.sessionId}`)}`} : (await office.status(browser.token,opened.sessionId,opened.token))});
 t.after(()=>client.dispose());await client.open();const bridge=client.attach(frame);
 client.receive({source:frame,origin:'https://office.example',data:{MessageId:'App_LoadingStatus',Values:{Status:'Document_Loaded'}}});
 assert.equal(await worker.runOnce(),'unknown');
 const attempt=(await db.prepare('SELECT state,error_code FROM provider_delivery_attempts WHERE document_id=?').get(doc.documentId));
 assert.equal(attempt.state,'unknown');assert.equal(attempt.error_code,divergence?'PROVIDER_CONFLICT':'PROVIDER_UNKNOWN');
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM provider_ingress_snapshots').get()).n,0);
 assert.equal((await hasIncomingSourceConflict(db,doc.documentId)),divergence);
 await client.check();assert.equal(!!client.snapshot().sourceChanged,divergence);assert.equal(bridge.snapshot().phase,divergence?'conflict':'ready');
 assert.equal((await office.status(browser.token,opened.sessionId,opened.token)).write,!divergence);
 assert.equal(await store.verify(saved.blob),true);
 if(divergence){
  const ingress=new OfficeIngress(db,store,{clock:()=>now});
  try{
   const saves=new OfficeSaves(db,store,ingress,{requireTimestamp:false,clock:()=>now,validator:{validate:async()=>{}}});
   await assert.rejects(saves.save({sessionId:opened.sessionId,token:opened.token,lock:'live-lock',declaredSize:9,lastModifiedTime:null},bytes('late edit')),{code:'CONFLICT'});
   assert.equal((await db.prepare('SELECT local_revision FROM documents WHERE id=?').get(doc.documentId)).local_revision,2,'a late OnlyOffice save cannot overwrite after the conflict');
   const recovery=(await ingress.recoveries('u',doc.documentId)).items.find(item=>item.state==='prepared');
   assert.ok(recovery?.blob,'a completed late upload remains available for recovery');
   assert.equal(await (await ingress.payloadStore('u',recovery.id)).verify(recovery.blob),true);
  }finally{await ingress.close();}
 }
 now+=2000;
 if(divergence){
  assert.equal(await worker.runOnce(),'unknown');
  assert.equal((await db.prepare('SELECT error_code FROM provider_delivery_attempts WHERE document_id=?').get(doc.documentId)).error_code,'PROVIDER_CONFLICT','a network failure during reconciliation cannot erase proven divergence');
  assert.equal((await hasIncomingSourceConflict(db,doc.documentId)),true);now+=2000;
 }
 assert.equal(await worker.runOnce(),'confirmed');
 assert.equal(uploads,1,'uncertain upload must only be read back, never repeated');assert.equal(reads,divergence?2:1);assert.equal(retired,reads);
 assert.equal((await hasIncomingSourceConflict(db,doc.documentId)),false);
 await client.check();assert.equal(!!client.snapshot().sourceChanged,divergence,'confirmed read-back cannot silently reopen an already fenced editor');
 assert.equal(bridge.snapshot().phase,divergence?'conflict':'ready');
});
