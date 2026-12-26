import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buffer} from 'node:stream/consumers';
import {openDatabase} from '../src/database.ts';
import {BlobStore} from '../src/storage/blobs.ts';
import {DocumentService} from '../src/documents.ts';
import {createSession} from '../src/auth/sessions.ts';
import {OfficeSessions} from '../src/office/sessions.ts';
import {OfficeSaves} from '../src/office/saves.ts';
import {OfficeIngress} from '../src/office/ingress.ts';
import {OfficeSourceGuard} from '../src/office/source-guard.ts';
const changed={Path:'Conflict.docx',Name:'Conflict.docx',ID:'remote-id',Size:16,ModTime:'2026-01-02',IsDir:false,MimeType:'application/octet-stream',Hashes:{md5:'b'.repeat(32)}};
const bytes=(text:string)=>(async function*(){yield Buffer.from(text);})();
async function fixture(t:any){
 const root=await mkdtemp(join(tmpdir(),'office-source-')),db=(await openDatabase(':memory:')),store=await BlobStore.open(root);
 t.after(async()=>{(await db.close());await rm(root,{recursive:true,force:true});});
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash) VALUES('u','u','U','!');INSERT INTO groups(id,name) VALUES('g','G');INSERT INTO memberships VALUES('u','g');INSERT INTO provider_connections(id,provider,label,encrypted_config,enabled,created_at,updated_at) VALUES('drive','google','Drive','a',1,1,1)"));
 const created=await new DocumentService(db,store).create({userId:'u',groupId:'g',title:'Conflict.docx',format:'docx',parentId:null,localOnly:true},bytes('original'));
 const id=created.documentId;(await db.prepare('UPDATE documents SET published_revision=1,provider_revision=1 WHERE id=?').run(id));
 (await db.prepare('INSERT INTO provider_source_bindings(document_id,connection_id,reference,fingerprint,confirmed_revision,created_at) VALUES(?,?,?,?,?,?)').run(id,'drive','remote-id',JSON.stringify(['rclone-drive-v1','remote-id','8','a'.repeat(32),'2026-01-01']),1,1));
 (await db.exec("INSERT INTO rclone_drive_mounts(connection_id,binary_path,config_path,mount_path,staging_path) VALUES('drive','/bin/rclone','/config','/mount','/stage');INSERT INTO rclone_drive_entries(connection_id,reference,path,metadata,seen_at) VALUES('drive','remote-id','Conflict.docx','{}',1)"));
 const office=new OfficeSessions(db),session=(await createSession(db,'u')),opened=(await office.open(session.token,id));
 return {db,store,id,office,session,opened};
}
(test('active rclone room reports external change without a local revision and retains rejected editor bytes',async t=>{
 const f=await fixture(t);(await f.office.lock(f.opened.sessionId,f.opened.token,'LOCK','editor-lock'));let remote='changed on Drive';
 const guard=new OfficeSourceGuard(f.db,async baseline=>{assert.equal(baseline.reference,'remote-id');assert.equal(remote,'changed on Drive');return changed;});
 t.after(()=>guard.close());await guard.check(f.opened.sessionId);
 const status=(await f.office.status(f.session.token,f.opened.sessionId,f.opened.token));assert.equal(status.changed,true);assert.equal(status.write,false);assert.equal(status.errorCode,'CONFLICT');
 assert.equal(((await f.db.prepare('SELECT local_revision FROM documents WHERE id=?').get(f.id)) as any).local_revision,1);
 assert.equal(((await f.db.prepare('SELECT count(*) AS n FROM events WHERE kind=?').get('office.source-conflict')) as any).n,1);
 const ingress=new OfficeIngress(f.db,f.store);t.after(async ()=>(await ingress.close()));
 const saves=new OfficeSaves(f.db,f.store,ingress,{requireTimestamp:false,validator:{validate:async()=>{}}});
 await assert.rejects((saves.save({sessionId:f.opened.sessionId,token:f.opened.token,lock:'editor-lock',declaredSize:12,lastModifiedTime:null},bytes('editor draft'))),(e:any)=>e.code==='CONFLICT');
 const receipt=(await f.db.prepare('SELECT id FROM office_ingress WHERE document_id=?').get(f.id)) as {id:string};
 const recovery=(await ingress.status('u',receipt.id));assert.equal(recovery.state,'prepared');assert.equal(recovery.errorCode,'CONFLICT');
 assert.equal((await buffer(await (await ingress.payloadStore('u',receipt.id)).read(recovery.blob!.digest))).toString(),'editor draft');
 assert.equal(remote,'changed on Drive');
}));
(test('a room advanced while its remote probe ran is never fenced by that old baseline',async t=>{
 const f=await fixture(t);let resolve!:(e:any)=>void;
 const guard=new OfficeSourceGuard(f.db,()=>new Promise(yes=>{resolve=yes;}));t.after(()=>guard.close());
 const checking=(await guard.check(f.opened.sessionId));await new Promise(r=>setImmediate(r));
 (await f.db.prepare('UPDATE office_sessions SET base_revision=base_revision+1 WHERE id=?').run(f.opened.sessionId));
 resolve(changed);await checking;
 assert.equal(((await f.db.prepare('SELECT superseded FROM office_sessions WHERE id=?').get(f.opened.sessionId)) as any).superseded,0);
}));
(test('provider outages do not become conflicts; probes deduplicate, throttle and time out',async t=>{
 const f=await fixture(t);let now=100,calls=0,release!:(value:any)=>void;
 const guard=new OfficeSourceGuard(f.db,()=>{calls++;return new Promise<any>(yes=>{release=yes;});},{clock:()=>now,timeoutMs:10,intervalMs:50});t.after(()=>guard.close());
 await Promise.all([(guard.check(f.opened.sessionId)),(guard.check(f.opened.sessionId))]);assert.equal(calls,1);
 now+=100;await guard.check(f.opened.sessionId);assert.equal(calls,1,'timed-out unresolved probe stays deduplicated');release(changed);await new Promise(r=>setImmediate(r));
 await guard.check(f.opened.sessionId);assert.equal(calls,2);release(changed);await new Promise(r=>setImmediate(r));
 const unavailable=new OfficeSourceGuard(f.db,async()=>{throw Error('PROVIDER_UNAVAILABLE');});t.after(()=>unavailable.close());await unavailable.check(f.opened.sessionId);
 assert.equal((await f.office.status(f.session.token,f.opened.sessionId,f.opened.token)).changed,false);
}));
for(const mode of ['different-file-id','timestamp-only'] as const)(test('does not confuse '+mode+' with a change to the original bytes',async t=>{
 const f=await fixture(t);const guard=new OfficeSourceGuard(f.db,async()=>mode==='different-file-id'?{...changed,ID:'a-different-file'}:{...changed,Size:8,Hashes:{md5:'a'.repeat(32)}});t.after(()=>guard.close());
 await guard.check(f.opened.sessionId);assert.equal((await f.office.status(f.session.token,f.opened.sessionId,f.opened.token)).changed,false);
}));
(test('a pending local save skips remote probing to avoid racing its own delivery',async t=>{
 const f=await fixture(t);(await f.db.prepare('UPDATE documents SET local_revision=local_revision+1 WHERE id=?').run(f.id));let calls=0;
 const guard=new OfficeSourceGuard(f.db,async()=>{calls++;return changed;});t.after(()=>guard.close());await guard.check(f.opened.sessionId);assert.equal(calls,0);
}));
(test('completed cooldowns never consume the four live probe slots',async t=>{
 const f=await fixture(t);let calls=0;const guard=new OfficeSourceGuard(f.db,async()=>{calls++;return {...changed,Size:8,Hashes:{md5:'a'.repeat(32)}};},{intervalMs:60000});t.after(()=>guard.close());
 const rooms=[f.opened.sessionId];
 for(let i=0;i<5;i++){
  const created=await new DocumentService(f.db,f.store).create({userId:'u',groupId:'g',title:'Extra'+i+'.docx',format:'docx',parentId:null,localOnly:true},bytes('original'));
  (await f.db.prepare('UPDATE documents SET published_revision=1,provider_revision=1 WHERE id=?').run(created.documentId));
  (await f.db.prepare('INSERT INTO provider_source_bindings(document_id,connection_id,reference,fingerprint,confirmed_revision,created_at) VALUES(?,?,?,?,?,?)').run(created.documentId,'drive','remote-id',JSON.stringify(['rclone-drive-v1','remote-id','8','a'.repeat(32),'2026-01-01']),1,1));
  rooms.push((await f.office.open(f.session.token,created.documentId)).sessionId);
 }
 for(const room of rooms)await guard.check(room);assert.equal(calls,6);
}));
(test('close aborts an active provider operation eagerly',async t=>{
 const f=await fixture(t);let aborted=false;const guard=new OfficeSourceGuard(f.db,(_baseline,signal)=>new Promise((_resolve,reject)=>{signal.addEventListener('abort',()=>{aborted=true;reject(Error('aborted'));},{once:true});}));
 const checking=(await guard.check(f.opened.sessionId));await new Promise(r=>setImmediate(r));guard.close();await checking;assert.equal(aborted,true);
}));
