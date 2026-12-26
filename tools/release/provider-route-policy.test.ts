import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {buildApp} from '../../apps/server/src/app.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {DocumentService} from '../../apps/server/src/documents.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
import {GoogleDiscoveryRequests} from '../../apps/server/src/providers/google-discovery-jobs.ts';
import {GoogleImportRequests} from '../../apps/server/src/providers/google-import-jobs.ts';

const origin = 'https://wiki.test';
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'wiki-route-policy-'));
  const db = (await openDatabase(':memory:'));
  const store = await BlobStore.open(root);
  (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('owner','owner','Owner','!','member'),('reader','reader','Reader','!','member'),('outsider','outsider','Outsider','!','member'),('simple','simple','Simple','!','simple'),('giga','giga','Giga','!','giga'),('other-giga','other-giga','Other Giga','!','giga'); INSERT INTO groups(id,name) VALUES('g','Group'); INSERT INTO memberships VALUES('owner','g'),('reader','g')"));
  const created = await new DocumentService(db, store).create({userId:'owner',groupId:'g',title:'Policy.txt',format:'txt',parentId:null,localOnly:true}, (async function* () { yield Buffer.from('local content'); })());
  (await db.prepare('UPDATE documents SET published_revision=1 WHERE id=?').run(created.documentId));
  const codec = new FernetCodec(randomBytes(32).toString('base64url'));
  const configs = new SecretConfigs(codec);
  const discovery = new GoogleDiscoveryRequests(db, configs);
  const imports = new GoogleImportRequests(db, configs);
  const app = (await buildApp({database:db,storage:store,publicUrl:origin,googleDiscovery:discovery,googleImports:imports}));
  t.after(async () => {await app.close(); codec.close(); (await db.close()); await rm(root,{recursive:true,force:true});});
  const sessions = Object.fromEntries((await (async()=>{const out=[];for(const value of ['owner','reader','outsider','simple','giga','other-giga'])out.push(await (async id => [id, (await createSession(db,id))])(value));return out;})()));
  const headers = (id: string, csrf = true) => ({cookie:`yourwiki_v2_session=${sessions[id].token}`,origin,...(csrf ? {'x-csrf-token':sessions[id].csrf} : {})});
  return {app,db,id:created.documentId,headers};
}
function envelope(response: {statusCode:number;json():unknown;headers:Record<string,unknown>}, status: number, code: string) {
  assert.equal(response.statusCode,status);
  assert.deepEqual(response.json(), {code,messageKey:`errors.${code.toLowerCase()}`,fieldErrors:{},retryable:false,operationId:null,recoveryActions:[],requestId:response.headers['x-request-id']});
}

for (const family of ['delivery','sync','discovery','import'] as const) test(`${family}: session, mutation origin/CSRF, authorization precede parsing and inputs`, async t => {
  const f = await fixture(t);
  const url = family === 'delivery' ? `/api/documents/${f.id}/provider-delivery/retry` : family === 'sync' ? `/api/documents/${f.id}/provider-sync/check` : family === 'discovery' ? '/api/admin/google/discovery' : '/api/admin/google/imports';
  const permitted = family === 'delivery' || family === 'sync' ? 'owner' : 'giga';
  const forbidden = family === 'delivery' || family === 'sync' ? 'reader' : 'simple';
  const before = (await f.db.prepare('SELECT count(*) AS n FROM jobs').get());
  for (const payload of ['{broken', '{}', 'x'.repeat(8192)]) {
    envelope(await f.app.inject({method:'POST',url:url+'?unexpected=1',headers:{origin:'https://evil.test','content-type':'application/json'},payload}),401,'SESSION_REQUIRED');
    envelope(await f.app.inject({method:'POST',url:url+'?unexpected=1',headers:{...f.headers(forbidden),'origin':'https://evil.test','content-type':'application/json'},payload}),403,'CSRF_REJECTED');
    envelope(await f.app.inject({method:'POST',url:url+'?unexpected=1',headers:{...f.headers(forbidden,false),'content-type':'application/json'},payload}),403,'CSRF_REJECTED');
    envelope(await f.app.inject({method:'POST',url:url+'?unexpected=1',headers:{...f.headers(forbidden),'content-type':'application/json'},payload}),403,'ACCESS_DENIED');
  }
  envelope(await f.app.inject({method:'POST',url,headers:{...f.headers(forbidden),'content-type':'application/xml'},payload:'<invalid/>'}),403,'ACCESS_DENIED');
  envelope(await f.app.inject({method:'POST',url,headers:{...f.headers(permitted),'content-type':'application/json'},payload:'{broken'}),400,'INVALID_REQUEST');
  envelope(await f.app.inject({method:'POST',url:url+'?unexpected=1',headers:{...f.headers(permitted),'content-type':'application/json'},payload:{}}),400,'INVALID_REQUEST');
  envelope(await f.app.inject({method:'POST',url,headers:{...f.headers(permitted),'content-type':'application/json'},payload:{}}),400,'INVALID_REQUEST');
  envelope(await f.app.inject({method:'POST',url,headers:{...f.headers(permitted),'content-type':'application/xml'},payload:'<invalid/>'}),415,'UNSUPPORTED_MEDIA_TYPE');
  envelope(await f.app.inject({method:'POST',url,headers:{...f.headers(permitted),'content-type':'application/json'},payload:'x'.repeat(8192)}),413,'PAYLOAD_TOO_LARGE');
  assert.deepEqual((await f.db.prepare('SELECT count(*) AS n FROM jobs').get()),before);
});

test('document reads retain visibility and writes require local write rights before input checks', async t => {
  const f = await fixture(t);
  for (const path of ['provider-delivery','provider-sync','provider-sync/actions']) {
    const url = `/api/documents/${f.id}/${path}`;
    assert.equal((await f.app.inject({url,headers:{cookie:f.headers('reader').cookie}})).statusCode,200);
    envelope(await f.app.inject({url:url+'?unexpected=1',headers:f.headers('outsider')}),404,'NOT_FOUND');
    envelope(await f.app.inject({url:url+'?unexpected=1',headers:f.headers('reader')}),400,'INVALID_REQUEST');
  }
  const malformed = `/api/documents/${f.id}/provider-sync/actions/not-a-uuid?unexpected=1`;
  envelope(await f.app.inject(malformed),401,'SESSION_REQUIRED');
  envelope(await f.app.inject({url:malformed,headers:f.headers('outsider')}),404,'NOT_FOUND');
  envelope(await f.app.inject({url:malformed,headers:f.headers('reader')}),400,'INVALID_REQUEST');
});

test('Google read routes remain CSRF-free and enforce giga before query inputs', async t => {
  const f = await fixture(t);
  for (const url of ['/api/admin/google/discovery/not-a-uuid','/api/admin/google/discovery/not-a-uuid/reconciliation','/api/admin/google/imports?connectionId=drive','/api/admin/google/imports/not-a-uuid','/api/admin/google/imports/options/drive?revision=1']) {
    const extra = url+(url.includes('?')?'&':'?')+'unexpected=1';
    envelope(await f.app.inject(extra),401,'SESSION_REQUIRED');
    envelope(await f.app.inject({url:extra,headers:{cookie:f.headers('simple').cookie}}),403,'ACCESS_DENIED');
    envelope(await f.app.inject({url:extra,headers:{cookie:f.headers('giga').cookie}}),400,'INVALID_REQUEST');
  }
  assert.equal((await f.app.inject({url:'/api/admin/google/imports?connectionId=drive',headers:{cookie:f.headers('giga').cookie}})).statusCode,200);
});

test('job handles remain actor-scoped before inputs and only explicit valid cancellation changes the job', async t => {
  const f = await fixture(t);
  (await f.db.exec("INSERT INTO provider_connections(id,provider,label,encrypted_config,enabled,created_at,updated_at) VALUES('drive','google','Drive','opaque',1,1,1)"));
  const admitted = await f.app.inject({method:'POST',url:'/api/admin/google/discovery',headers:f.headers('giga'),payload:{requestId:randomUUID(),connectionId:'drive',baseRevision:1,folderId:null,previousOperationId:null}});
  assert.equal(admitted.statusCode,202,admitted.body);
  const id = admitted.json().operationId;
  const status = '/api/admin/google/discovery/'+id;
  assert.equal((await f.app.inject({url:status,headers:{cookie:f.headers('giga').cookie}})).json().state,'queued');
  for (const url of [status,status+'/reconciliation','/api/admin/google/imports/'+randomUUID()])
    envelope(await f.app.inject({url:url+'?unexpected=1',headers:f.headers('other-giga')}),404,'NOT_FOUND');
  envelope(await f.app.inject({method:'POST',url:status+'/cancel?unexpected=1',headers:{...f.headers('other-giga'),'content-type':'application/json'},payload:'{broken'}),404,'NOT_FOUND');
  envelope(await f.app.inject({method:'POST',url:status+'/cancel?unexpected=1',headers:{...f.headers('other-giga',false),'content-type':'application/json'},payload:'{broken'}),403,'CSRF_REJECTED');
  envelope(await f.app.inject({method:'POST',url:status+'/cancel?unexpected=1',headers:f.headers('giga'),payload:{}}),400,'INVALID_REQUEST');
  envelope(await f.app.inject({method:'POST',url:status+'/cancel',headers:f.headers('giga'),payload:{extra:true}}),400,'INVALID_REQUEST');
  assert.equal((await f.app.inject({url:status,headers:f.headers('giga')})).json().state,'queued');
  const cancelled = await f.app.inject({method:'POST',url:status+'/cancel',headers:f.headers('giga'),payload:{}});
  assert.equal(cancelled.statusCode,200,cancelled.body);
  assert.equal(cancelled.json().errorCode,'PROVIDER_CANCELLED');
});

test('a session revoked while a valid body is parsed is rechecked before operation validation', async t => {
  const f = await fixture(t);
  f.app.addHook('preParsing',async()=>{(await f.db.prepare("DELETE FROM sessions WHERE user_id='owner'").run());});
  envelope(await f.app.inject({method:'POST',url:`/api/documents/${f.id}/provider-delivery/retry`,headers:f.headers('owner'),payload:{}}),401,'SESSION_REQUIRED');
});
