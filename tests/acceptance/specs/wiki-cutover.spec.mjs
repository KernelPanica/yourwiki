import {test, expect} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../../../apps/server/src/database.ts';
import {BlobStore} from '../../../apps/server/src/storage/blobs.ts';
import {DocumentService} from '../../../apps/server/src/documents.ts';
import {buildApp} from '../../../apps/server/src/app.ts';
import {createSession} from '../../../apps/server/src/auth/sessions.ts';
import {bindExistingSource} from '../../../apps/server/src/providers/source-bindings.ts';
import {rcloneFingerprint} from '../../../apps/server/src/rclone/client.ts';
import {RcloneStorageWorker} from '../../../apps/server/src/rclone/storage-worker.ts';
import {activateOfficeOnly} from '../../../apps/server/src/rclone/cutover-policy.ts';

test('WK-01 @partial cutover hides native Drive files and retains existing Office files', async ({browser}) => {
  const directory = await mkdtemp(join(tmpdir(), 'wiki-wk01-cutover-'));
  const db = openDatabase(':memory:');
  const storage = await BlobStore.open(directory);
  const app = buildApp({
    database: db, storage,
    webRoot: fileURLToPath(new URL('../../../apps/web/dist/', import.meta.url)),
    siteProducts: {fetch: async () => Response.json({products: []})},
  });
  let context;
  try {
    // Synthetic catalogue only: /bin/false prevents any accidental Drive command.
    db.exec(`INSERT INTO users(id,username,display_name,password_hash,admin_role)
      VALUES('wk01-owner','wk01-owner','WK01 Owner','!','giga');
      INSERT INTO groups(id,name) VALUES('wk01-group','WK01 Group');
      INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at)
      VALUES('wk01-drive','google','Synthetic Drive','encrypted',1,1);
      INSERT INTO rclone_drive_mounts(connection_id,binary_path,config_path,mount_path,staging_path)
      VALUES('wk01-drive','/bin/false','/unused/config','/unused/mount','/unused/stage');`);
    const documents = {};
    const service = new DocumentService(db, storage);
    for (const native of [true, false]) {
      const title = native ? 'WK01 Native.docx' : 'WK01 Office.docx';
      const document = await service.create({localOnly: true, userId: 'wk01-owner',
        groupId: 'wk01-group', parentId: null, title, format: 'docx'},
      (async function* () { yield Buffer.from('Stored synthetic Office payload'); })());
      const entry = {ID: native ? 'native' : 'office', Path: title, Name: title,
        Size: native ? -1 : document.blob.size, ModTime: '2026-11-23T00:00:00Z',
        MimeType: native ? 'application/vnd.google-apps.document' : 'application/octet-stream',
        IsDir: false, Hashes: {md5: 'a'.repeat(32)}};
      bindExistingSource(db, {documentId: document.documentId, connectionId: 'wk01-drive',
        reference: entry.ID, fingerprint: rcloneFingerprint(entry), confirmedRevision: 1,
        confirmedDigest: document.blob.digest, confirmedSize: document.blob.size, now: Date.now()});
      documents[native ? 'native' : 'office'] = document.documentId;
    }
    const origin = await app.listen({host: '127.0.0.1', port: 0});
    context = await browser.newContext({locale: 'en-US', storageState: {cookies: [], origins: []}});
    await context.addCookies([{name: 'yourwiki_v2_session',
      value: createSession(db, 'wk01-owner').token, url: origin}]);
    const page = await context.newPage();
    await page.goto(origin);
    await page.getByRole('searchbox').fill('WK01');
    await expect(page.locator(`.file-list a[href="/documents/${documents.native}"]`)).toBeVisible();
    await expect(page.locator(`.file-list a[href="/documents/${documents.office}"]`)).toBeVisible();

    // Exercise the real trusted activation boundary against this isolated database.
    activateOfficeOnly(db, 'wk01-drive');
    await page.reload();
    await page.getByRole('searchbox').fill('WK01');
    await expect(page.locator(`.file-list a[href="/documents/${documents.office}"]`)).toBeVisible();
    await expect(page.locator(`.file-list a[href="/documents/${documents.native}"]`)).toHaveCount(0);
    const native = await context.request.get(`${origin}/api/documents/${documents.native}`);
    expect(native.status()).toBe(404);
    const office = await context.request.get(`${origin}/api/documents/${documents.office}`);
    expect(office.status()).toBe(200);
    expect((await office.json()).id).toBe(documents.office);
    expect(db.prepare('SELECT COUNT(*) AS count FROM documents').get().count).toBe(2);
    expect(db.prepare('SELECT SUM(trashed) AS count FROM resources').get().count).toBe(0);
  } finally {
    try { await context?.close(); } finally {
      try { await app.close(); } finally {
        db.close();
        await rm(directory, {recursive: true, force: true});
      }
    }
  }
});

test('WK-01 confirmed Drive import appears in an open folder before preview conversion', async ({browser}, testInfo) => {
  const directory = await mkdtemp(join(tmpdir(), 'wiki-wk01-live-list-'));
  const db = openDatabase(':memory:');
  const storage = await BlobStore.open(directory);
  const app = buildApp({
    database: db, storage,
    webRoot: fileURLToPath(new URL('../../../apps/web/dist/', import.meta.url)),
    siteProducts: {fetch: async () => Response.json({products: []})},
  });
  const folderId = 'c0bf470e-03f5-4db4-beb2-fd300c9ced9e';
  let context;
  try {
    db.exec(`INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES
      ('drive-owner','drive-owner','Drive Owner','!','giga'),('drive-reader','drive-reader','Drive Reader','!','member');
      INSERT INTO groups(id,name) VALUES('drive-group','Drive Group');
      INSERT INTO memberships VALUES('drive-reader','drive-group');
      INSERT INTO resources(id,kind,parent_id,owner_id,group_id) VALUES
      ('${folderId}','folder',NULL,'drive-owner','drive-group');
      INSERT INTO folder_names VALUES('${folderId}','Drive folder');
      INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at)
      VALUES('drive-import','google','Synthetic Drive','encrypted',1,1);
      INSERT INTO google_storage_mounts(connection_id,actor_id,group_id,connection_revision)
      VALUES('drive-import','drive-owner','drive-group',1);
      INSERT INTO provider_mounts(connection_id,folder_id,path) VALUES('drive-import','${folderId}','/Drive folder');`);
    db.prepare(`INSERT INTO rclone_drive_mounts(connection_id,binary_path,config_path,mount_path,staging_path)
      VALUES('drive-import','/bin/false','/unused/config',?,?)`).run(directory, join(directory,'staging'));
    const origin = await app.listen({host: '127.0.0.1', port: 0});
    context = await browser.newContext({locale: 'en-US', storageState: {cookies: [], origins: []}});
    await context.addCookies([{name: 'yourwiki_v2_session',
      value: createSession(db, 'drive-reader').token, url: origin}]);
    const page = await context.newPage();
    let navigations = 0;
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    const feed = page.waitForResponse(response => response.url().endsWith('/api/changes') && response.ok());
    await page.goto(origin + '/folders/' + folderId);
    await feed;
    const link = page.getByRole('link', {name: 'New on Drive.docx'});
    await expect(link).toHaveCount(0);

    const payload = Buffer.from('office fixture');
    const office = {ID:'drive-file', Path:'New on Drive.docx', Name:'New on Drive.docx',
      Size:payload.length, ModTime:'2026-11-23T00:00:00Z', IsDir:false,
      MimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      Hashes:{md5:createHash('md5').update(payload).digest('hex')}};
    const native = {...office, ID:'native-file', Path:'Native on Drive.docx', Name:'Native on Drive.docx',
      Size:-1, MimeType:'application/vnd.google-apps.document', Hashes:{}};
    const worker = new RcloneStorageWorker(db, storage, {createClient: runtime => ({
      runtime, check(){},
      async list(){return [native, office];},
      async refresh(){},
      async stat(){return office;},
      async *exportNative(){throw Error('Native export must stay explicit');},
    })});
    await writeFile(join(directory,office.Path),payload);
    const started = performance.now();
    expect(await worker.runOnce()).toBe('scanned');
    await expect(link.first()).toBeVisible({timeout: 5000});
    const elapsedMs = Math.round(performance.now()-started);
    await testInfo.attach('local discovery to open-folder latency', {body:JSON.stringify({elapsedMs,remote:'synthetic metadata and local mount bytes'}),contentType:'application/json'});
    console.info(`Local synthetic discovery to open folder: ${elapsedMs} ms`);
    expect(db.prepare('SELECT COUNT(*) AS count FROM documents').get().count).toBe(1);
    await expect(page.getByRole('link',{name:native.Name})).toHaveCount(0);
    expect(navigations).toBe(1);
    expect(db.prepare('SELECT published_revision FROM documents WHERE title=?').get('New on Drive.docx').published_revision).toBeNull();
  } finally {
    try { await context?.close(); } finally {
      try { await app.close(); } finally {
        db.close();
        await rm(directory, {recursive: true, force: true});
      }
    }
  }
});
