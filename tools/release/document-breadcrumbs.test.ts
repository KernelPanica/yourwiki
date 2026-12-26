import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {buildApp} from '../../apps/server/src/app.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {DocumentService} from '../../apps/server/src/documents.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';

test('document paths and folder deep links include only authorized ancestors',async t=>{
  const root=await mkdtemp(join(tmpdir(),'wiki-breadcrumbs-')),db=(await openDatabase(':memory:')),storage=await BlobStore.open(root);
  const app=(await buildApp({database:db,storage,publicUrl:'http://127.0.0.1:3100'}));
  t.after(async()=>{await app.close();(await db.close());await rm(root,{recursive:true,force:true});});
  (await db.exec(`INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('owner','owner','Owner','!','giga'),('reader','reader','Reader','!','member'),('stranger','stranger','Stranger','!','member');
    INSERT INTO groups(id,name) VALUES('g','Group');
    INSERT INTO resources(id,kind,parent_id,owner_id,group_id,inherit_permissions,user_policies) VALUES
      ('top','folder',NULL,'owner','g',0,'{"reader":{"read":true}}'),
      ('hidden','folder','top','owner','g',0,'{"reader":{"read":false}}'),
      ('nested','folder','hidden','owner','g',0,'{"reader":{"read":true}}');
    INSERT INTO folder_names(resource_id,name) VALUES('top','Top folder'),('hidden','Private folder'),('nested','Nested folder');`));
  const created=await new DocumentService(db,storage).create({localOnly:true,userId:'owner',parentId:'nested',title:'File.md',format:'md'},(async function*(){yield Buffer.from('file');})());
  const id=created.documentId;
  (await db.prepare('UPDATE documents SET published_revision=1 WHERE id=?').run(id));
  const headers=async (user:string)=>({cookie:'yourwiki_v2_session='+(await createSession(db,user)).token});
  const reader=(await headers('reader')),owner=(await headers('owner')),stranger=(await headers('stranger'));
  const expected=[{id:'top',title:'Top folder'},{id:'nested',title:'Nested folder'}];
  const info=await app.inject({url:'/api/documents/'+id,headers:reader});
  assert.equal(info.statusCode,200,info.body);
  assert.deepEqual(info.json().breadcrumbs,expected);
  assert.equal(info.body.includes('Private folder'),false);
  const view=await app.inject({url:'/api/documents/'+id+'/view',headers:reader});
  assert.equal(view.statusCode,200,view.body);
  assert.deepEqual(view.json().document.breadcrumbs,expected);
  const folder=await app.inject({url:'/api/library?parent=nested',headers:reader});
  assert.equal(folder.statusCode,200,folder.body);
  assert.deepEqual(folder.json().breadcrumbs,expected);
  assert.ok(folder.json().items.some((item:{id:string})=>item.id===id));
  assert.equal((await app.inject({url:'/api/library?parent=hidden',headers:reader})).statusCode,404);
  assert.equal((await app.inject({url:'/api/library?parent='+id,headers:reader})).statusCode,404);
  assert.equal((await app.inject({url:'/api/documents/'+id,headers:stranger})).statusCode,404);
  const complete=await app.inject({url:'/api/documents/'+id,headers:owner});
  assert.deepEqual(complete.json().breadcrumbs,[{id:'top',title:'Top folder'},{id:'hidden',title:'Private folder'},{id:'nested',title:'Nested folder'}]);
  (await db.prepare('UPDATE resources SET parent_id=NULL WHERE id=?').run(id));
  assert.equal((await app.inject({url:'/api/documents/'+id,headers:reader})).statusCode,404);
  assert.deepEqual((await app.inject({url:'/api/documents/'+id,headers:owner})).json().breadcrumbs,[]);
});
