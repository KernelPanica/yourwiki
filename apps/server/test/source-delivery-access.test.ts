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
 const root=await mkdtemp(join(tmpdir(),'source-delivery-')),db=(await openDatabase(':memory:')),store=await BlobStore.open(root),documents=new DocumentService(db,store);
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash) VALUES('owner','owner','Owner','!'),('reader','reader','Reader','!');INSERT INTO groups(id,name) VALUES('team','Team');INSERT INTO memberships VALUES('owner','team'),('reader','team');INSERT INTO resources(id,kind,owner_id,group_id) VALUES('folder','folder','owner','team');INSERT INTO folder_names VALUES('folder','Folder')"));
 const session=(await createSession(db,'reader')),headers={cookie:'yourwiki_v2_session='+session.token},app=(await buildApp({database:db,storage:store,publicUrl:'https://wiki.example.test'}));
 t.after(async()=>{await app.close();(await db.close());await rm(root,{recursive:true,force:true});});
 async function create(format:string,source:string){const result=await documents.create({userId:'owner',parentId:'folder',title:'Document.'+format,format,localOnly:true},bytes(source));(await db.prepare('UPDATE documents SET published_revision=1 WHERE id=?').run(result.documentId));return result;}
 async function preview(result:Awaited<Awaited<ReturnType<typeof create>>>,kind:'pdf'|'document'|'canvas',artifacts:{digest:string;size:number;name:string;mimeType:string}[]){
  const manifest={schemaVersion:1,documentId:result.documentId,revision:1,sourceDigest:result.blob.digest,converterVersion:'preview-v2',kind,primary:artifacts[0]!.name,artifacts};
  const stored=await store.put(bytes(JSON.stringify(manifest)),{maxBytes:1024**2});
  (await db.prepare('INSERT INTO previews(document_id,revision,manifest_digest,converter_version,created_at) VALUES(?,?,?,?,?)').run(result.documentId,1,stored.digest,'preview-v2',Date.now()));
  (await db.prepare('INSERT INTO preview_manifests(manifest_digest,document_id,revision,converter_version,created_at) VALUES(?,?,?,?,?)').run(stored.digest,result.documentId,1,'preview-v2',Date.now()));
  return stored;
 }
 return {db,store,documents,app,headers,create,preview};
}

(test('source delivery authorization follows site, inherited, and document export policy',async t=>{
 const f=await fixture(t),document=await f.create('md','# source\n'),access=new AccessService(f.db);
 const reset=async ()=>{(await f.db.prepare('UPDATE app_state SET export_disabled=0 WHERE id=1').run());(await f.db.prepare("UPDATE resources SET export_disabled=0 WHERE id IN ('folder',?)").run(document.documentId));};
 (await reset());assert.equal((await access.allowsSourceDelivery('reader',document.documentId)),true);
 for(const deny of [
  async ()=>(await f.db.prepare('UPDATE app_state SET export_disabled=1 WHERE id=1').run()),
  async ()=>(await f.db.prepare("UPDATE resources SET export_disabled=1 WHERE id='folder'").run()),
  async ()=>(await f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(document.documentId)),
 ]){(await reset());(await deny());assert.equal((await access.allowsSourceDelivery('reader',document.documentId)),false);}
 (await reset());assert.equal((await access.allowsSourceDelivery('reader',document.documentId)),true);
}));

(test('text and graph source require export while authorized readers retain source access',async t=>{
 const f=await fixture(t),text=await f.create('md','# private source\n'),graph=await f.create('canvas','{"nodes":[],"edges":[]}');
 const texts=new TextDocuments(f.db,f.store),content=new ContentParity(f.db,f.store);
 assert.equal((await texts.read('reader',text.documentId,()=>{})).source,'# private source\n');
 assert.equal((await content.graph('reader',graph.documentId,()=>{})).source,'{"nodes":[],"edges":[]}');
 for(const id of [text.documentId,graph.documentId])(await f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(id));
 await assert.rejects((texts.read('reader',text.documentId,()=>{})),(error:any)=>error.code==='ACCESS_DENIED');
 await assert.rejects((content.graph('reader',graph.documentId,()=>{})),(error:any)=>error.code==='ACCESS_DENIED');
}));

(test('source-backed previews and PDF layers require export but derived previews remain readable',async t=>{
 const f=await fixture(t),pdf=await f.create('pdf','%PDF-1.7\noriginal bytes'),rendered=await f.store.put(bytes('rendered preview'),{maxBytes:100});
 const manifest=await f.preview(pdf,'pdf',[{...pdf.blob,name:'content',mimeType:'application/pdf'},{...rendered,name:'rendered',mimeType:'image/png'}]),layer=await f.store.put(bytes('%PDF-1.7\nannotated layer'),{maxBytes:100});
 (await f.db.prepare('INSERT INTO pdf_layer_versions(document_id,revision,base_revision,digest,size,author_id,created_at) VALUES(?,?,?,?,?,?,?)').run(pdf.documentId,1,1,layer.digest,layer.size,'owner',Date.now()));
 (await f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(pdf.documentId));
 const base=`/api/documents/${pdf.documentId}/previews/${manifest.digest}/assets/`;
 assert.equal((await f.app.inject({url:base+'content',headers:f.headers})).statusCode,403);
 const derived=await f.app.inject({url:base+'rendered',headers:f.headers});assert.equal(derived.statusCode,200);assert.equal(derived.body,'rendered preview');
 assert.equal((await f.app.inject({url:`/api/documents/${pdf.documentId}/pdf/layers/1`,headers:f.headers})).statusCode,403);
 (await f.db.prepare('UPDATE resources SET export_disabled=0 WHERE id=?').run(pdf.documentId));
 assert.equal((await f.app.inject({url:base+'content',headers:f.headers})).body,'%PDF-1.7\noriginal bytes');
 assert.equal((await f.app.inject({url:`/api/documents/${pdf.documentId}/pdf/layers/1`,headers:f.headers})).body,'%PDF-1.7\nannotated layer');
}));

(test('Office capabilities require export and stop working after policy revocation',async t=>{
 const f=await fixture(t),document=await f.create('docx','office source'),session=(await createSession(f.db,'reader')),office=new OfficeSessions(f.db);
 (await f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(document.documentId));
 await assert.rejects(async ()=>(await office.open(session.token,document.documentId,false)),(error:any)=>error.code==='ACCESS_DENIED');
 (await f.db.prepare('UPDATE resources SET export_disabled=0 WHERE id=?').run(document.documentId));
 const opened=(await office.open(session.token,document.documentId,false));assert.equal((await office.authorize(opened.sessionId,opened.token)).export,true);
 (await f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(document.documentId));
 const status=(await office.status(session.token,opened.sessionId,opened.token));assert.equal(status.export,false);assert.equal(status.write,false);
 await assert.rejects(async ()=>(await office.authorize(opened.sessionId,opened.token)),(error:any)=>error.code==='ACCESS_DENIED');
}));

(test('export-disabled text readers retain derived HTML preview without source access',async t=>{
 const f=await fixture(t),document=await f.create('md','# private source\n'),html=await f.store.put(bytes('<h1>private source</h1>'),{maxBytes:100});
 const manifest=await f.preview(document,'document',[{...html,name:'content',mimeType:'text/html'}]);
 (await f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(document.documentId));
 assert.equal((await f.app.inject({url:`/api/documents/${document.documentId}/text`,headers:f.headers})).statusCode,403);
 const view=await f.app.inject({url:`/api/documents/${document.documentId}/view`,headers:f.headers});assert.equal(view.statusCode,200);assert.equal(view.json().document.capabilities.export,false);
 const preview=await f.app.inject({url:`/api/documents/${document.documentId}/previews/${manifest.digest}/assets/content`,headers:f.headers});assert.equal(preview.statusCode,200);assert.equal(preview.body,'<h1>private source</h1>');
}));

(test('history preview denies PDF preparation and source-equivalent receipts while retaining derived HTML',async t=>{
 const {HistoryPreviews}=await import('../src/history-previews.ts'),{historyPreviewVersion}=await import('../src/history-preview-manifest.ts');
 const f=await fixture(t),previews=new HistoryPreviews(f.db,f.store);t.after(async ()=>(await previews.close()));
 async function seed(format:string,source:string,equivalent:boolean){
  const document=await f.create(format,source);
  await f.preview(document,format==='pdf'?'pdf':'document',[{...document.blob,name:'content',mimeType:format==='pdf'?'application/pdf':'text/html'}]);
  const inserted=(await f.db.prepare("INSERT INTO history_entries(document_id,kind,source_revision,layer_revision,digest,size,title,format,captured_by,captured_by_name,created_at) VALUES(?,'source',1,NULL,?,?,'Archived',?,'owner','Owner',?)").run(document.documentId,document.blob.digest,document.blob.size,format,Date.now()));
  const row=(await f.db.prepare('SELECT id,public_id FROM history_entries WHERE id=?').get(inserted.lastInsertRowid)) as {id:number;public_id:number};
  const requested=await previews.request('owner',document.documentId,row.public_id),id=requested.preparedId!;
  const namespace=await f.store.uploadStore(id),artifact=equivalent?document.blob:await namespace.put(bytes('<p>rendered</p>'),{maxBytes:100});
  const manifest={schemaVersion:1,documentId:document.documentId,entryId:row.public_id,preparedId:id,converterVersion:historyPreviewVersion,sourceDigest:document.blob.digest,sourceSize:document.blob.size,format,kind:format==='pdf'?'pdf':'document',primary:'content',artifacts:[{...artifact,name:'content',mimeType:format==='pdf'?'application/pdf':'text/html',storage:equivalent?'main':'prepared'}]};
  const ref=await namespace.put(bytes(JSON.stringify(manifest)),{maxBytes:10000});(await f.db.prepare("UPDATE history_previews SET state='ready',manifest_digest=?,manifest_size=? WHERE id=?").run(ref.digest,ref.size,id));
  return {documentId:document.documentId,entryId:row.public_id,id};
 }
 const pdf=await seed('pdf','%PDF-original',true),sourceEquivalent=await seed('md','<p>original</p>',true),derived=await seed('md','# source',false);
 for(const item of [pdf,sourceEquivalent,derived])(await f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(item.documentId));
 const denied=(error:any)=>error.code==='ACCESS_DENIED';
 await assert.rejects((previews.request('reader',pdf.documentId,pdf.entryId)),denied);
 for(const item of [pdf,sourceEquivalent]){await assert.rejects((previews.view('reader',item.documentId,item.entryId,item.id)),denied);await assert.rejects((previews.asset('reader',item.documentId,item.entryId,item.id,'content')),denied);}
 assert.equal((await previews.view('reader',derived.documentId,derived.entryId,derived.id)).manifest.kind,'document');
 (await f.db.prepare('UPDATE resources SET export_disabled=0 WHERE id=?').run(pdf.documentId));
 const granted=await previews.asset('reader',pdf.documentId,pdf.entryId,pdf.id,'content');(await f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(pdf.documentId));
 // A previously obtained stream must recheck export policy before sending bytes.
 await assert.rejects(async()=>{for await(const _ of granted.bytes){}},denied);
}));

(test('current source-equivalent previews recheck policy after asynchronous storage read',async t=>{
 const f=await fixture(t),pdf=await f.create('pdf','%PDF-original'),manifest=await f.preview(pdf,'pdf',[{...pdf.blob,name:'content',mimeType:'application/pdf'}]);
 const read=f.store.read.bind(f.store);f.store.read=async(...args:Parameters<typeof read>)=>{const stream=await read(...args);if(args[0]===pdf.blob.digest)(await f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(pdf.documentId));return stream;};
 const response=await f.app.inject({url:`/api/documents/${pdf.documentId}/previews/${manifest.digest}/assets/content`,headers:f.headers});assert.equal(response.statusCode,403,response.body);assert.equal(response.body.includes('%PDF-original'),false);
}));

(test('view selects prepared derived HTML for denied PDF and explains missing result',async t=>{
 const f=await fixture(t),pdf=await f.create('pdf','%PDF-original'),html=await f.store.put(bytes('<p>rendered pages</p>'),{maxBytes:100});
 await f.preview(pdf,'pdf',[{...pdf.blob,name:'content',mimeType:'application/pdf'},{...html,name:'rendered',mimeType:'text/html'}]);
 (await f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(pdf.documentId));
 const view=await f.app.inject({url:`/api/documents/${pdf.documentId}/view`,headers:f.headers});assert.equal(view.statusCode,200);assert.equal(view.json().manifest.kind,'document');assert.equal(view.json().manifest.primary,'rendered');assert.equal(view.json().manifest.artifacts.some((x:any)=>x.digest===pdf.blob.digest),false);
 const other=await f.create('pdf','%PDF-no-render');await f.preview(other,'pdf',[{...other.blob,name:'content',mimeType:'application/pdf'}]);(await f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(other.documentId));
 const restricted=await f.app.inject({url:`/api/documents/${other.documentId}/view`,headers:f.headers});assert.equal(restricted.json().manifest.kind,'restricted');assert.deepEqual(restricted.json().manifest.artifacts,[]);
 (await f.db.prepare('UPDATE resources SET user_policies=? WHERE id=?').run(JSON.stringify({reader:{visible:false}}),pdf.documentId));assert.equal((await f.app.inject({url:`/api/documents/${pdf.documentId}/view`,headers:f.headers})).statusCode,404);
}));


(test('generated canvas rendition is readable without export while original JSON stays denied',async t=>{
 const {convert}=await import('../src/worker/conversion.ts');const f=await fixture(t),graph=await f.create('canvas',JSON.stringify({nodes:[{type:'text',text:'Visible',secret:'HIDDEN-METADATA'}],edges:[],secret:'HIDDEN-ROOT'}));
 const result=await convert(f.store,graph.blob,'canvas',new AbortController().signal),receipt=await f.preview(graph,'canvas',result.artifacts);
 (await f.db.prepare('UPDATE resources SET export_disabled=1 WHERE id=?').run(graph.documentId));
 const view=await f.app.inject({url:`/api/documents/${graph.documentId}/view`,headers:f.headers});assert.equal(view.json().manifest.kind,'document');assert.equal(view.json().manifest.primary,'rendered');
 const base=`/api/documents/${graph.documentId}/previews/${receipt.digest}/assets/`;assert.equal((await f.app.inject({url:base+'content',headers:f.headers})).statusCode,403);
 const html=await f.app.inject({url:base+'rendered',headers:f.headers});assert.equal(html.statusCode,200);assert.match(html.body,/Visible/);assert.doesNotMatch(html.body,/HIDDEN/);
}));
