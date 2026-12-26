import {PreviewWorker} from '../../apps/server/src/worker/preview-worker.ts';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {buildApp} from '../../apps/server/src/app.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {DocumentService} from '../../apps/server/src/documents.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';

test('rename requires write permission and preserves stable Wiki links, source bindings and revisions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wiki-rename-'));
  const db = (await openDatabase(':memory:'));
  const storage = await BlobStore.open(directory);
  const origin = 'http://127.0.0.1:3100';
  const app = (await buildApp({database: db, storage, publicUrl: origin}));
  t.after(async () => {
    try { await app.close(); } finally { (await db.close()); await rm(directory, {recursive: true, force: true}); }
  });
  (await db.exec(`
    INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES
      ('owner','owner','Owner','!','member'), ('reader','reader','Reader','!','member'),
      ('writer','writer','Writer','!','member'), ('stranger','stranger','Stranger','!','member'),
      ('admin','admin','Admin','!','giga');
    INSERT INTO groups(id,name) VALUES ('documents','Documents');
    INSERT INTO memberships VALUES ('owner','documents');
  `));
  const created = await new DocumentService(db, storage).create(
    {localOnly: true, userId: 'owner', groupId: 'documents', parentId: null, title: 'Before.md', format: 'md'},
    (async function* () { yield Buffer.from('Synthetic Markdown version'); })(),
  );
  const id = created.documentId, route = '/api/documents/' + id;
  (await db.prepare('UPDATE resources SET user_policies=? WHERE id=?').run(
    JSON.stringify({reader: {read:true}, writer:{read:true,write:true}, stranger:{read:false}}),id));
  assert.equal(await new PreviewWorker(db,storage).runOnce(),'published',JSON.stringify((await db.prepare('SELECT kind,error_code FROM jobs').all())));
  (await db.exec("INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at) VALUES('source','local','Source','synthetic',1,1)"));
  (await db.prepare(`INSERT INTO provider_source_bindings(document_id,connection_id,reference,fingerprint,confirmed_revision,created_at)
    VALUES(?, 'source', 'source-doc-id', 'unchanged', 1, 1)`).run(id));
  const headers = Object.fromEntries((await (async()=>{const out=[];for(const value of ['owner','reader','writer','stranger','admin'])out.push(await (async user => {
    const session = (await createSession(db, user));
    return [user, {cookie:'yourwiki_v2_session='+session.token, 'x-csrf-token':session.csrf, origin}];
  })(value));return out;})()));
  const patch = async (who: string, title: string, baseTitle='Before.md') => (await app.inject({
    method:'PATCH',url:route,headers:headers[who],payload:{title,baseTitle},
  }));
  const get = async () => (await app.inject({url:route, headers:headers.reader}));
  assert.equal((await get()).json().title,'Before.md');
  assert.equal((await patch('reader','Denied.md')).statusCode,403);
  assert.equal((await patch('stranger','Hidden.md')).statusCode,404);
  assert.equal((await patch('writer','../invalid.md')).statusCode,400);
  const noCsrf=await app.inject({method:'PATCH',url:route,headers:{cookie:headers.writer.cookie,origin},payload:{title:'Invalid.md',baseTitle:'Before.md'}});
  assert.equal(noCsrf.statusCode,403);
  const renamed=await patch('writer','After.md');
  assert.equal(renamed.statusCode,200,renamed.body);
  assert.deepEqual(renamed.json(),{id,title:'After.md'});
  assert.equal((await patch('writer','After.md')).statusCode,200,'retry is idempotent');
  assert.equal((await patch('writer','Stale.md')).statusCode,409);
  const current=(await get()).json();
  assert.equal(current.title,'After.md');
  assert.equal(current.id,id);
  assert.equal(current.localRevision,1);
  assert.deepEqual((await db.prepare('SELECT reference FROM provider_source_bindings WHERE document_id=?').get(id)), {reference:'source-doc-id'});
  assert.deepEqual((await db.prepare("SELECT count(*) n FROM events WHERE document_id=? AND kind='document.renamed'").get(id)), {n:1});
  const search=await app.inject({url:'/api/documents?q=After',headers:headers.reader});
  assert.deepEqual(search.json().items.map((item:{id:string})=>item.id),[id]);
  const confirmation=await app.inject({url:'/api/admin/trash/confirmation/resource/'+id,headers:headers.admin});
  const moved=await app.inject({method:'POST',url:'/api/admin/trash/objects/resource/'+id,headers:headers.admin,payload:{confirmation:confirmation.json().confirmation}});
  assert.equal(moved.statusCode,200,moved.body);
  assert.equal((await get()).statusCode,404);
  assert.equal((await patch('writer','Trashed.md','After.md')).statusCode,404);
  const trash=await app.inject({url:'/api/admin/trash',headers:headers.admin});
  const entry=trash.json().items.find((item:{objectId:string})=>item.objectId===id);
  const restored=await app.inject({method:'POST',url:'/api/admin/trash/entries/'+entry.id+'/restore',headers:headers.admin});
  assert.equal(restored.statusCode,200,restored.body);
  assert.equal((await get()).json().title,'After.md');
  assert.equal((await get()).json().id,id);
  const download=await app.inject({url:route+'/content',headers:{...headers.reader,range:'bytes=0-8'}});
  assert.equal(download.statusCode,206);
  assert.equal(download.body,'Synthetic');

});
