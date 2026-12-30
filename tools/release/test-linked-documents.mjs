import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase} from '../../apps/server/src/database.ts';
import {buildApp} from '../../apps/server/src/app.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {DocumentService} from '../../apps/server/src/documents.ts';
import {randomBytes} from 'node:crypto';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';
import {createSession,tokenHash} from '../../apps/server/src/auth/sessions.ts';
import {bindExistingSource} from '../../apps/server/src/providers/source-bindings.ts';
import {LinkedDocuments} from '../../apps/server/src/integrations/documents.ts';

async function fixture(t,mfa=false){
 const directory=await mkdtemp(join(tmpdir(),'wiki-linked-'));
 const db=(await openDatabase(':memory:')),storage=await BlobStore.open(directory),origin='https://wiki.example.test';
 (await db.exec(`INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES
 ('admin','admin','Admin','!','giga'),('reader','reader','Reader','!','member'),('other','other','Other','!','member');
 INSERT INTO groups(id,name) VALUES('private','Private');
 INSERT INTO memberships VALUES('reader','private');
 INSERT INTO resources(id,kind,owner_id,group_id,inherit_permissions,policy) VALUES
 ('folder','folder','admin','private',0,'{"owner":{"read":true,"write":true},"group":{"read":true,"write":false}}');
 INSERT INTO folder_names VALUES('folder','General');`));
 const doc=await new DocumentService(db,storage).create({localOnly:true,userId:'admin',groupId:'private',parentId:'folder',title:'Original.md',format:'md'},(async function*(){yield Buffer.from('Synthetic confidential text');})());
 (await db.prepare('UPDATE documents SET published_revision=local_revision WHERE id=?').run(doc.documentId));
 const issuer='https://space.example.test',transport='http://yourspace:3200';
 const codec=new FernetCodec(randomBytes(32).toString('base64url'));
 const apiTokens=new Map();
 for(const actor of ['admin','reader','other']){
  const token='yse_'+randomBytes(32).toString('base64url');
  apiTokens.set(actor,token);
  (await db.prepare('INSERT INTO yourspace_identities VALUES(?,?,?)').run(issuer,actor,actor));
 }
 const delegation=new Map(['admin','reader','other'].map(actor=>[actor,randomBytes(32).toString('base64url')]));
 const authFetch=async(url,request)=>{
  if(String(url)===transport+'/oauth/introspect'){
   const token=new URLSearchParams(request.body).get('token');
   const sub=[...delegation].find(([,credential])=>credential===token)?.[0];
   return Response.json(sub?{active:true,iss:issuer,aud:'yourwiki',sub,client_id:'yourtask',scope:'wiki:documents',
    ...(mfa?{acr:'mfa'}:{}),exp:Math.floor(Date.now()/1000)+60,token_type:'Bearer'}:{active:false});
  }
  assert.equal(String(url),transport+'/oauth/external-token/introspect');
  assert.equal(request.redirect,'error');
  const body=new URLSearchParams(request.body);
  const subject=[...apiTokens].find(([,token])=>token===body.get('token'))?.[0];
  return Response.json(subject?{active:true,iss:issuer,aud:'yourwiki',sub:subject,operation:body.get('operation'),
   exp:Math.floor(Date.now()/1000)+60,token_type:'Bearer'}:{active:false});
 };
 const app=(await buildApp({database:db,storage,publicUrl:origin,contentSecrets:new SecretConfigs(codec),
  yourspaceLogin:{issuer,clientId:'yourwiki',clientSecret:'fixture',integrationOrigin:transport,integrationBearer:true,integrationExternalBearer:true,fetch:authFetch}}));
 const sessions=Object.fromEntries((await (async()=>{const out=[];for(const value of ['admin','reader','other'])out.push(await (async id=>{
  const session=(await createSession(db,id));
  (await db.prepare('INSERT INTO yourspace_sessions VALUES(?,?,?,?,?)').run(tokenHash(session.token),issuer,id,'fixture',Date.now()));
  return [id,session];
 })(value));return out;})()));
 t.after(async()=>{await app.close();if(db.open)(await db.close());codec.close();await rm(directory,{recursive:true,force:true});});
 const headers=id=>({cookie:'yourwiki_v2_session='+sessions[id].token,origin,'x-csrf-token':sessions[id].csrf});
 const apiHeaders=id=>({authorization:'Bearer '+apiTokens.get(id)});
 const metadata=async (actor='reader',id=doc.documentId)=>(await app.inject({url:'/api/integrations/documents/'+id,headers:apiHeaders(actor)}));
 return {db,app,doc,origin,headers,apiHeaders,metadata,delegation};
}

test('Task searches through the current Wiki membership only and cannot see removed documents or drafts',async t=>{
 const {db,app,doc,origin,apiHeaders,delegation}=await fixture(t);
 const url='/api/internal/integrations/documents/search?q=OrIgInAl';
 const run=actor=>app.inject({url,headers:{authorization:'Bearer '+delegation.get(actor)}});
 const found=await run('reader');
 assert.equal(found.statusCode,200,found.body);
 assert.deepEqual(found.json(),{items:[{id:doc.documentId,title:'Original.md',url:origin+'/documents/'+doc.documentId}],nextCursor:null});
 assert.deepEqual((await run('other')).json(),{items:[],nextCursor:null});
 assert.equal((await run('admin')).statusCode,401);
 assert.equal((await app.inject({url,headers:apiHeaders('reader')})).statusCode,401);
 await db.prepare('UPDATE documents SET published_revision=NULL WHERE id=?').run(doc.documentId);
 assert.deepEqual((await run('reader')).json().items,[]);
 await db.prepare('UPDATE documents SET published_revision=local_revision WHERE id=?').run(doc.documentId);
 await db.prepare("DELETE FROM memberships WHERE user_id='reader'").run();
 assert.deepEqual((await run('reader')).json().items,[]);
});

test('Task browses folders with readable paths, follows stable IDs across moves and accepts verified administrator MFA',async t=>{
 const {db,app,doc,origin,delegation}=await fixture(t,true);
 const request=async(actor,path)=>{
  const reply=await app.inject({url:'/api/internal/integrations/documents/'+path,headers:{authorization:'Bearer '+delegation.get(actor)}});
  assert.equal(reply.statusCode,200,reply.body);
  return reply.json();
 };
 await db.prepare("UPDATE documents SET title='Тестовый документ.md' WHERE id=?").run(doc.documentId);
 await db.prepare("UPDATE folder_names SET name='Test' WHERE resource_id='folder'").run();
 const query='search?resources=1&q='+encodeURIComponent('Тестовый документ');
 const match={id:doc.documentId,title:'Тестовый документ.md',url:origin+'/documents/'+doc.documentId,kind:'document',path:['Test']};
 assert.deepEqual((await request('admin',query)).items,[match]);
 assert.equal((await request('admin',doc.documentId)).title,match.title);
 assert.deepEqual((await request('reader','search?resources=1&q=')).items,[
  {id:'folder',title:'Test',url:origin+'/folders/folder',kind:'folder',path:[]}
 ]);
 assert.deepEqual((await request('reader','search?resources=1&q=&parent=folder')).items,[match]);
 assert.deepEqual((await request('other',query)).items,[]);
 assert.equal((await request('other','folders/folder')).id,null);
 await db.exec(`INSERT INTO resources(id,kind,parent_id,owner_id,group_id,inherit_permissions) VALUES
  ('sub','folder','folder','admin','private',1);
  INSERT INTO folder_names VALUES('sub','Moved');
  UPDATE folder_names SET name='Renamed' WHERE resource_id='folder';`);
 await db.prepare("UPDATE resources SET parent_id='sub' WHERE id=?").run(doc.documentId);
 assert.deepEqual((await request('reader',query)).items,[{...match,path:['Renamed','Moved']}]);
 const moved=await request('reader','folders/sub');
 assert.equal(moved.url,origin+'/folders/sub');
 assert.deepEqual(moved.path,['Renamed']);
 await db.prepare("DELETE FROM memberships WHERE user_id='reader'").run();
 assert.deepEqual((await request('reader',query)).items,[]);
 assert.equal((await request('reader','folders/sub')).title,null);
 assert.equal((await request('reader',doc.documentId)).id,null);
});

test('linked metadata preserves ID, follows names and reports authorized trash, restore and permanent deletion',async t=>{
 const f=await fixture(t),id=f.doc.documentId;
 let response=await f.metadata();assert.equal(response.statusCode,200,response.body);
 assert.deepEqual(response.json(),{id,url:f.origin+'/documents/'+id,title:'Original.md',state:'available',access:'read',source:{type:'local',name:'YourWiki'},original:{available:false,reason:'source_access_not_verified'},canRequestAccess:false});
 const rename=await f.app.inject({method:'PATCH',url:'/api/documents/'+id,headers:f.headers('admin'),payload:{title:'Renamed.md',baseTitle:'Original.md'}});
 assert.equal(rename.statusCode,200,rename.body);assert.equal(rename.json().id,id);
 assert.equal((await f.metadata()).json().title,'Renamed.md');
 const confirmation=(await f.app.inject({url:'/api/admin/trash/confirmation/resource/folder',headers:f.headers('admin')})).json().confirmation;
 assert.equal((await f.app.inject({method:'POST',url:'/api/admin/trash/objects/resource/folder',headers:f.headers('admin'),payload:{confirmation}})).statusCode,200);
 const trashed=(await f.metadata()).json();assert.equal(trashed.id,id);assert.equal(trashed.state,'trashed');assert.equal(trashed.access,'none');
 const hidden=(await f.metadata('other')).json();assert.equal(hidden.state,'unavailable');assert.equal(hidden.id,null);assert.equal(hidden.title,null);
 const entry=(await f.app.inject({url:'/api/admin/trash',headers:f.headers('admin')})).json().items.find(item=>item.objectId==='folder');
 assert.equal((await f.app.inject({method:'POST',url:'/api/admin/trash/entries/'+entry.id+'/restore',headers:f.headers('admin')})).statusCode,200);
 assert.equal((await f.metadata()).json().state,'available');
 const next=(await f.app.inject({url:'/api/admin/trash/confirmation/resource/'+id,headers:f.headers('admin')})).json().confirmation;
 await f.app.inject({method:'POST',url:'/api/admin/trash/objects/resource/'+id,headers:f.headers('admin'),payload:{confirmation:next}});
 const removed=(await f.app.inject({url:'/api/admin/trash',headers:f.headers('admin')})).json().items.find(item=>item.objectId===id);
 const purged=await f.app.inject({method:'POST',url:'/api/admin/trash/entries/'+removed.id+'/purge',headers:f.headers('admin'),payload:{confirmName:'Renamed.md'}});
 assert.equal(purged.statusCode,200,purged.body);
 const deleted=(await f.metadata()).json();assert.equal(deleted.id,id);assert.equal(deleted.state,'deleted');assert.equal(deleted.title,null);assert.equal(deleted.source,null);
 assert.equal((await f.metadata('other')).json().state,'unavailable');
 assert.equal((await f.app.inject({url:'/api/documents/'+id+'/text',headers:f.headers('reader')})).statusCode,404);
 (await f.db.prepare("DELETE FROM memberships WHERE user_id='reader'").run());
 assert.equal((await f.metadata()).json().state,'unavailable','revoked ACL cannot reveal tombstone');
});

test('resolver supports stable Wiki and Google URLs and never resolves or exposes inaccessible sources',async t=>{
 const f=await fixture(t),id=f.doc.documentId;
 (await f.db.prepare("INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at) VALUES('drive','google','Team Drive','synthetic',1,1)").run());
 (await bindExistingSource(f.db,{documentId:id,connectionId:'drive',reference:'source-file',fingerprint:'verified-fixture',confirmedRevision:1,confirmedDigest:f.doc.blob.digest,confirmedSize:f.doc.blob.size,now:Date.now()}));
 for(const source of [f.origin+'/documents/'+id,'https://docs.google.com/document/d/source-file/edit','https://drive.google.com/file/d/source-file/view','https://drive.google.com/open?id=source-file']){
  const response=await f.app.inject({url:'/api/integrations/documents/resolve?'+new URLSearchParams({url:source}),headers:f.apiHeaders('reader')});
  assert.equal(response.statusCode,200,response.body);assert.equal(response.json().id,id);assert.equal(response.json().source.type,'google');assert.equal(response.json().original.available,false);
 }
 const renamed=await f.app.inject({method:'PATCH',url:'/api/documents/'+id,headers:f.headers('admin'),payload:{title:'After rename.md',baseTitle:'Original.md'}});
 assert.equal(renamed.statusCode,200,renamed.body);
 for(const source of [f.origin+'/documents/'+id,'https://docs.google.com/document/d/source-file/edit']){
  const response=await f.app.inject({url:'/api/integrations/documents/resolve?'+new URLSearchParams({url:source}),headers:f.apiHeaders('reader')});
  assert.equal(response.statusCode,200);assert.equal(response.json().id,id);assert.equal(response.json().title,'After rename.md');
 }
 for(const source of ['http://127.0.0.1/private','https://attacker.example/documents/'+id,'https://docs.google.com.evil/document/d/source-file/edit']){
  const response=await f.app.inject({url:'/api/integrations/documents/resolve?'+new URLSearchParams({url:source}),headers:f.apiHeaders('reader')});
  assert.equal(response.statusCode,200);assert.equal(response.json().state,'unavailable');
 }
 const denied=await f.app.inject({url:'/api/integrations/documents/resolve?'+new URLSearchParams({url:'https://docs.google.com/document/d/source-file/edit'}),headers:f.apiHeaders('other')});
 assert.equal(denied.json().source,null);assert.equal(denied.json().title,null);assert.equal(denied.json().canRequestAccess,false);
 assert.equal((await f.app.inject('/api/integrations/documents/'+id)).statusCode,401);
});

test('metadata warm local response remains below the 500ms status budget without reading file bytes',async t=>{
 const f=await fixture(t);await f.metadata();const timings=[];
 for(let i=0;i<30;i++){
  const started=performance.now(),response=await f.metadata();
  timings.push(performance.now()-started);assert.equal(response.statusCode,200);assert.equal(response.json().title,'Original.md');
 }
 const maximum=Math.max(...timings);assert.ok(maximum<500,`Local max ${maximum.toFixed(2)}ms`);
 t.diagnostic(`30 warm local metadata requests with synthetic introspection: max=${maximum.toFixed(2)}ms mean=${(timings.reduce((a,b)=>a+b)/timings.length).toFixed(2)}ms; no network issuer or Drive`);
});

test('original link requires the existing verified recipient and export receipts',async t=>{
 const f=await fixture(t),id=f.doc.documentId;
 (await f.db.prepare("INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at) VALUES('drive','google','Team Drive','synthetic',1,1)").run());
 (await bindExistingSource(f.db,{documentId:id,connectionId:'drive',reference:'source-file',fingerprint:'verified-fixture',confirmedRevision:1,confirmedDigest:f.doc.blob.digest,confirmedSize:f.doc.blob.size,now:Date.now()}));
 assert.equal((await f.metadata()).json().original.available,false);
 (await f.db.exec(`INSERT INTO provider_google_identities(user_id,subject,email,verified_at) VALUES('reader','google-reader','reader@example.test',1);
 INSERT INTO provider_google_grants(reference,recipient,connection_id,connection_revision,desired_role,applied_role,permission_id,state,checked_at)
 VALUES('source-file','reader@example.test','drive',1,'reader','reader','grant','synced',1);
 INSERT INTO provider_google_export_rules(reference,connection_id,connection_revision,desired,applied,state,checked_at) VALUES('source-file','drive',1,0,0,'synced',1);
 INSERT INTO provider_google_object_metadata VALUES('source-file','drive',1,'binary','Source','application/octet-stream','1','[]',1);`));
 assert.deepEqual((await f.metadata()).json().original,{available:true,url:'https://drive.google.com/file/d/source-file/view'});
 (await f.db.prepare("UPDATE provider_google_grants SET state='pending'").run());
 const fenced=(await f.metadata()).json();assert.equal(fenced.original.available,false);assert.equal('url' in fenced.original,false);
 const invalid=await f.app.inject({url:'/api/integrations/documents/'+id,headers:{...f.headers('reader'),authorization:'Bearer '+ 'x'.repeat(43)}});
 assert.equal(invalid.statusCode,401,'invalid Bearer never falls back to a valid Wiki cookie');
 assert.equal((await f.app.inject({url:'/api/integrations/documents/'+id,headers:f.headers('reader')})).statusCode,401,'Wiki cookies are not integration credentials');
});


test('shared token ACL snapshot cannot inherit a concurrent promotion and malformed Wiki URLs stay hidden',async t=>{
 const f=await fixture(t),documents=new LinkedDocuments(f.db,f.origin),id=f.doc.documentId;
 assert.equal((await documents.metadata('reader',id,true)).access,'read');
 (await f.db.prepare("UPDATE users SET admin_role='simple' WHERE id='reader'").run());
 assert.equal((await documents.metadata('reader',id,true)).state,'unavailable');
 assert.equal((await documents.resolve('reader',f.origin+'/documents/'+id,true)).state,'unavailable');
 assert.equal((await documents.resolve('reader',f.origin+'/documents/%E0%A4%A')).state,'unavailable');
 (await f.db.close());
 await assert.rejects(async ()=>(await documents.resolve('reader',f.origin+'/documents/'+id)),/not open|closed/,'database failure must propagate, not masquerade as unavailable');
});
