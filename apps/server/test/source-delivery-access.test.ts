import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../src/database.ts';
import {BlobStore} from '../src/storage/blobs.ts';
import {DocumentService} from '../src/documents.ts';
import {AccessService} from '../src/access.ts';
import {TextDocuments} from '../src/text/service.ts';
import {ContentParity} from '../src/content-parity/service.ts';
import {OfficeSessions} from '../src/office/sessions.ts';
import {createSession} from '../src/auth/sessions.ts';
import {buildApp} from '../src/app.ts';

const bytes=(value:string)=>(async function*(){yield Buffer.from(value);})();

async function fixture(t:any){
 const root=await mkdtemp(join(tmpdir(),'source-delivery-')),db=openDatabase(':memory:'),store=await BlobStore.open(root),documents=new DocumentService(db,store);
 db.exec("INSERT INTO users(id,username,display_name,password_hash) VALUES('owner','owner','Owner','!'),('reader','reader','Reader','!');INSERT INTO groups(id,name) VALUES('team','Team');INSERT INTO memberships VALUES('owner','team'),('reader','team');INSERT INTO resources(id,kind,owner_id,group_id) VALUES('folder','folder','owner','team');INSERT INTO folder_names VALUES('folder','Folder')");
 const session=createSession(db,'reader'),headers={cookie:'yourwiki_v2_session='+session.token},app=buildApp({database:db,storage:store,publicUrl:'https://wiki.example.test'});
 t.after(async()=>{await app.close();db.close();await rm(root,{recursive:true,force:true});});
 async function create(format:string,source:string){const result=await documents.create({userId:'owner',parentId:'folder',title:'Document.'+format,format,localOnly:true},bytes(source));db.prepare('UPDATE documents SET published_revision=1 WHERE id=?').run(result.documentId);return result;}
 async function preview(result:Awaited<ReturnType<typeof create>>,kind:'pdf'|'document',artifacts:{digest:string;size:number;name:string;mimeType:string}[]){
  const manifest={schemaVersion:1,documentId:result.documentId,revision:1,sourceDigest:result.blob.digest,converterVersion:'preview-v2',kind,primary:artifacts[0]!.name,artifacts};
  const stored=await store.put(bytes(JSON.stringify(manifest)),{maxBytes:1024**2});
  db.prepare('INSERT INTO previews(document_id,revision,manifest_digest,converter_version,created_at) VALUES(?,?,?,?,?)').run(result.documentId,1,stored.digest,'preview-v2',Date.now());
  db.prepare('INSERT INTO preview_manifests(manifest_digest,document_id,revision,converter_version,created_at) VALUES(?,?,?,?,?)').run(stored.digest,result.documentId,1,'preview-v2',Date.now());
  return stored;
 }
 return {db,store,documents,app,headers,create,preview};
}

test('source delivery authorization follows site, inherited, and document export policy',async t=>{
 const f=await fixture(t),document=await f.create('md','# source\n'),access=new AccessService(f.db);
 const reset=()=>{f.db.prepare('UPDATE app_state SET export_disabled=0 WHERE id=1').run();f.db.prepare("UPDATE resources SET export_disabled=0 WHERE id IN ('folder',?)").run(document.documentId);};
 reset();assert.equal(access.allowsSourceDelivery('reader',document.documentId),true);
 for(const deny of [
  ()=>f.db.prepare('UPDATE app_state SET export_disabled=1 WHERE id=1').run(),
  ()=>f.db.prepare("UPDATE resources SET export_disabled=1 WHERE id='folder'").run(),
  ()=>f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(document.documentId),
 ]){reset();deny();assert.equal(access.allowsSourceDelivery('reader',document.documentId),false);}
 reset();assert.equal(access.allowsSourceDelivery('reader',document.documentId),true);
});

test('text and graph source require export while authorized readers retain source access',async t=>{
 const f=await fixture(t),text=await f.create('md','# private source\n'),graph=await f.create('canvas','{"nodes":[],"edges":[]}');
 const texts=new TextDocuments(f.db,f.store),content=new ContentParity(f.db,f.store);
 assert.equal((await texts.read('reader',text.documentId,()=>{})).source,'# private source\n');
 assert.equal((await content.graph('reader',graph.documentId,()=>{})).source,'{"nodes":[],"edges":[]}');
 for(const id of [text.documentId,graph.documentId])f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(id);
 await assert.rejects(texts.read('reader',text.documentId,()=>{}),(error:any)=>error.code==='ACCESS_DENIED');
 await assert.rejects(content.graph('reader',graph.documentId,()=>{}),(error:any)=>error.code==='ACCESS_DENIED');
});

test('source-backed previews and PDF layers require export but derived previews remain readable',async t=>{
 const f=await fixture(t),pdf=await f.create('pdf','%PDF-1.7\noriginal bytes'),rendered=await f.store.put(bytes('rendered preview'),{maxBytes:100});
 const manifest=await f.preview(pdf,'pdf',[{...pdf.blob,name:'content',mimeType:'application/pdf'},{...rendered,name:'rendered',mimeType:'image/png'}]),layer=await f.store.put(bytes('%PDF-1.7\nannotated layer'),{maxBytes:100});
 f.db.prepare('INSERT INTO pdf_layer_versions(document_id,revision,base_revision,digest,size,author_id,created_at) VALUES(?,?,?,?,?,?,?)').run(pdf.documentId,1,1,layer.digest,layer.size,'owner',Date.now());
 f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(pdf.documentId);
 const base=`/api/documents/${pdf.documentId}/previews/${manifest.digest}/assets/`;
 assert.equal((await f.app.inject({url:base+'content',headers:f.headers})).statusCode,403);
 const derived=await f.app.inject({url:base+'rendered',headers:f.headers});assert.equal(derived.statusCode,200);assert.equal(derived.body,'rendered preview');
 assert.equal((await f.app.inject({url:`/api/documents/${pdf.documentId}/pdf/layers/1`,headers:f.headers})).statusCode,403);
 f.db.prepare('UPDATE resources SET export_disabled=0 WHERE id=?').run(pdf.documentId);
 assert.equal((await f.app.inject({url:base+'content',headers:f.headers})).body,'%PDF-1.7\noriginal bytes');
 assert.equal((await f.app.inject({url:`/api/documents/${pdf.documentId}/pdf/layers/1`,headers:f.headers})).body,'%PDF-1.7\nannotated layer');
});

test('Office capabilities require export and stop working after policy revocation',async t=>{
 const f=await fixture(t),document=await f.create('docx','office source'),session=createSession(f.db,'reader'),office=new OfficeSessions(f.db);
 f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(document.documentId);
 assert.throws(()=>office.open(session.token,document.documentId,false),(error:any)=>error.code==='ACCESS_DENIED');
 f.db.prepare('UPDATE resources SET export_disabled=0 WHERE id=?').run(document.documentId);
 const opened=office.open(session.token,document.documentId,false);assert.equal(office.authorize(opened.sessionId,opened.token).export,true);
 f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(document.documentId);
 const status=office.status(session.token,opened.sessionId,opened.token);assert.equal(status.export,false);assert.equal(status.write,false);
 assert.throws(()=>office.authorize(opened.sessionId,opened.token),(error:any)=>error.code==='ACCESS_DENIED');
});
