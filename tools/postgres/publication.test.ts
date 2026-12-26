import test from 'node:test';
import assert from 'node:assert/strict';
import pg from './node_modules/pg/lib/index.js';
import Fastify from '../../apps/server/node_modules/fastify/fastify.js';
import {registerDocumentDownload} from '../../apps/server/src/http/document-download.ts';
import {sessionCookie} from '../../apps/server/src/auth/logout.ts';
import {PostgresSessions} from '../../apps/server/src/postgres/sessions.ts';
import {sessionStore} from '../../apps/server/src/auth/session-stores/integrated.ts';
import {convert} from '../../apps/server/src/worker/conversion.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {publishPostgresPreview} from '../../apps/server/src/postgres/preview-publication.ts';
import {stagePreparedVersion} from '../../apps/server/src/postgres/preview-request.ts';
import {PostgresJobQueue} from '../../apps/server/src/postgres/jobs.ts';
import {PostgresDocumentMetadata} from '../../apps/server/src/postgres/document-metadata.ts';
import {PostgresPreviewWorker} from '../../apps/server/src/postgres/preview-worker.ts';
import type {PreviewManifest} from '../../apps/server/src/preview-manifest.ts';

test('PG preview publication fences stale revisions and leases and restores original and preview bytes', async t => {
  const pool = new pg.Pool({connectionString:process.env.YOURWIKI_TEST_POSTGRES_URL});
  t.after(() => pool.end());
  const store = await BlobStore.open(process.env.YOURWIKI_TEST_BLOB_ROOT!);
  const bytes = '# Wiki fixture source';
  const read = async (digest: string) => {
    const chunks = [];
    for await (const chunk of await store.read(digest)) chunks.push(chunk);
    return Buffer.concat(chunks).toString();
  };
  if (!process.env.YOURWIKI_TEST_RESTORED) {
    await pool.query(`INSERT INTO users(id,username,display_name,password_hash) VALUES('preview-owner','preview-owner','Owner','!');
      INSERT INTO groups(id,name) VALUES('preview-group','Preview');
      INSERT INTO resources(id,kind,owner_id,group_id) VALUES('preview-doc','document','preview-owner','preview-group');
      INSERT INTO documents(id,title,format,created_at) VALUES('preview-doc','Fixture','md',100)`);
    const put = async (value: string) => (await store.put((async function*(){yield Buffer.from(value)})(), {maxBytes:100}));
    const source = await put(bytes);
    const converted = await convert(store,source,'md',new AbortController().signal,{nativeMarkdown:true});
    const stage = async (base: number, rollback = false) => {
      const conn = await pool.connect();
      try {
        await conn.query('BEGIN');
        const result = await stagePreparedVersion(conn,'preview-doc',base,'preview-owner',source,'preview-v2',100);
        await conn.query(rollback?'ROLLBACK':'COMMIT');
        return result;
      } catch (error) {await conn.query('ROLLBACK');throw error;} finally {conn.release();}
    };
    const queue = new PostgresJobQueue(pool);
    const rolledBack = await stage(0,true);
    assert.equal(await queue.status(rolledBack.jobId),null);
    const writes = await Promise.allSettled([stage(0),stage(0)]);
    assert.equal(writes.filter(r=>r.status==='fulfilled').length,1);
    assert.ok(writes.some(r=>r.status==='rejected'&&r.reason.code==='CONFLICT'));
    const first = (await queue.claim(100,10,'preview.prepare'))!;
    await stage(1);
    const manifest: PreviewManifest = {schemaVersion:1, documentId:'preview-doc', revision:1, sourceDigest:source.digest,
      converterVersion:'preview-v2',...converted};
    assert.equal(await publishPostgresPreview(pool,store,first,manifest,()=>101),'superseded');
    const second = (await queue.claim(102,10,'preview.prepare'))!;
    manifest.revision=2;
    const fault = (code:string) => (error:any) => error?.code===code;
    await assert.rejects(publishPostgresPreview(pool,store,second,{...manifest,sourceDigest:'0'.repeat(64)},()=>103),fault('INVALID_PREVIEW'));
    let checks=0;
    await assert.rejects(publishPostgresPreview(pool,store,second,manifest,()=>++checks<4?103:112),fault('LEASE_LOST'));
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM previews')).rows[0].n,0);
    const owner = (await queue.claim(112,10,'preview.prepare'))!;
    await assert.rejects(publishPostgresPreview(pool,store,second,manifest,()=>113),fault('LEASE_LOST'));
    assert.equal(await publishPostgresPreview(pool,store,owner,manifest,()=>113),'published');
    await pool.query(`INSERT INTO users(id,username,display_name,password_hash) VALUES('preview-reader','preview-reader','Reader','!');
      INSERT INTO memberships(user_id,group_id) VALUES('preview-owner','preview-group'),('preview-reader','preview-group')`);
    const repo=new PostgresDocumentMetadata(pool);
    const input={userId:'preview-owner',groupId:'preview-group',parentId:null,title:'Worker document',format:'md'};
    await assert.rejects(repo.createWithSource(input,{digest:'invalid',size:1}),fault('INVALID_REQUEST'));
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM documents WHERE title='Worker document'")).rows[0].n,0);
    const {documentId}=await repo.createWithSource(input,source);
    await assert.rejects(repo.saveLocalSource('preview-reader',documentId,1,source),fault('NOT_FOUND'));
    const worker = new PostgresPreviewWorker(pool,store);
    assert.equal(await worker.runOnce(),'published');
    await assert.rejects(repo.saveLocalSource('preview-reader',documentId,1,source),fault('ACCESS_DENIED'));
    const edited=await put('# Edited by the owner');
    const saves=await Promise.allSettled([
      repo.saveLocalSource(input.userId,documentId,1,edited),
      repo.saveLocalSource(input.userId,documentId,1,edited),
    ]);
    assert.equal(saves.filter(r=>r.status==='fulfilled').length,1);
    assert.ok(saves.some(r=>r.status==='rejected'&&r.reason.code==='CONFLICT'));
    assert.equal(await worker.runOnce(),'published');
    assert.equal(await worker.runOnce(),'idle');
  }
  const rows = await pool.query(`SELECT v.digest,p.manifest_digest FROM documents d JOIN document_versions v
    ON v.document_id=d.id AND v.revision=d.published_revision JOIN previews p ON p.document_id=d.id
    AND p.revision=v.revision WHERE d.id='preview-doc' AND d.published_revision=2`);
  assert.equal(rows.rowCount,1);
  assert.equal(await read(rows.rows[0].digest),bytes);
  const preview=JSON.parse(await read(rows.rows[0].manifest_digest));
  assert.equal(preview.artifacts[0].mimeType,'text/html');
  assert.match(await read(preview.artifacts[0].digest),/Wiki fixture source/);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM events WHERE kind='preview.published'")).rows[0].n,3);
  const worked = await pool.query("SELECT manifest_digest FROM previews p JOIN documents d ON d.id=p.document_id WHERE d.title='Worker document' AND p.revision=d.local_revision AND d.local_revision=2");
  const actual = JSON.parse(await read(worked.rows[0].manifest_digest));
  assert.match(await read(actual.artifacts[0].digest),/Edited by the owner/);
  const repo=new PostgresDocumentMetadata(pool), sessions=new PostgresSessions(pool,sessionStore);
  const app=(await Fastify());t.after(async ()=>(await app.close()));
  registerDocumentDownload(app,store,async req=>(await sessions.authenticate(sessionCookie(req))),async (user,id)=>(await repo.publishedSource(user,id)));
  const {rows:[doc]}=await pool.query("SELECT id FROM documents WHERE title='Worker document'");
  const url='/api/documents/'+doc.id+'/content';
  const reader=await sessions.create('preview-reader');
  const headers={cookie:'yourwiki_v2_session='+reader.token};
  assert.equal((await app.inject({url})).statusCode,401);
  const response=await app.inject({url,headers});
  assert.equal(response.statusCode,200);assert.equal(response.body,'# Edited by the owner');
  const range=await app.inject({url,headers:{...headers,range:'bytes=2-7'}});
  assert.equal(range.statusCode,206);assert.equal(range.body,'Edited');
  await pool.query('UPDATE resources SET export_disabled=1 WHERE id=$1',[doc.id]);
  try {assert.equal((await app.inject({url,headers})).statusCode,403);}
  finally {await pool.query('UPDATE resources SET export_disabled=0 WHERE id=$1',[doc.id]);}

});
