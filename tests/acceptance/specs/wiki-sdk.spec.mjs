import {test, expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../../../apps/server/src/database.ts';
import {BlobStore} from '../../../apps/server/src/storage/blobs.ts';
import {DocumentService} from '../../../apps/server/src/documents.ts';
import {buildApp} from '../../../apps/server/src/app.ts';
import {createSession} from '../../../apps/server/src/auth/sessions.ts';

const fromServer = createRequire(new URL('../../../apps/server/package.json', import.meta.url));
const {LocalStorage} = await import(pathToFileURL(fromServer.resolve('@yourworkspace/storage-local')).href);
const payload = Buffer.from([0x00, 0x13, 0x80, 0xff]);
const publicUrl = 'http://127.0.0.1:3100';

test('Wiki document uses packaged SDK UI and downloads a real attachment after ACL', async ({browser}, testInfo) => {
  const root = await mkdtemp(join(tmpdir(), 'wiki-sdk-'));
  const storage = await BlobStore.open(root);
  const db = openDatabase(':memory:');
  const app = buildApp({
    database:db, storage, publicUrl,
    webRoot:fileURLToPath(new URL('../../../apps/web/dist/', import.meta.url)),
    siteProducts:{fetch:async()=>Response.json({products:[]})},
  });
  const originalGet = LocalStorage.prototype.get;
  const keys = [];
  LocalStorage.prototype.get = function(key) {
    keys.push(key);
    return originalGet.call(this, key);
  };
  let owner, reader;
  try {
    db.exec(`INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES
      ('owner','owner','SDK owner','!','giga'),('reader','reader','SDK reader','!','member'),
      ('outsider','outsider','SDK outsider','!','member');
      INSERT INTO groups(id,name) VALUES('private','SDK private');
      INSERT INTO memberships VALUES('reader','private');
      INSERT INTO resources(id,kind,parent_id,owner_id,group_id) VALUES
        ('guides','folder',NULL,'owner','private'),('team','folder','guides','owner','private');
      INSERT INTO folder_names(resource_id,name) VALUES ('guides','Guides'),('team','Team');`);
    const created = await new DocumentService(db, storage).create({
      localOnly:true,userId:'owner',groupId:'private',parentId:'team',title:'SDK document.md',format:'md',
    }, (async function*(){yield Buffer.from('# SDK fixture');})());
    const id = created.documentId;
    db.prepare('UPDATE documents SET published_revision=1 WHERE id=?').run(id);
    db.prepare('UPDATE resources SET inherit_permissions=0, policy=?, export_disabled=1 WHERE id=?')
      .run(JSON.stringify({owner:{read:true,write:true},group:{read:true,write:false}}),id);
    const origin = await app.listen({host:'127.0.0.1', port:0});
    const ownerSession = createSession(db, 'owner');
    const base = origin + '/api/documents/' + id + '/attachments';
    owner = await browser.newContext({locale:'en-US',colorScheme:'light',viewport:{width:1440,height:900},storageState:{cookies:[],origins:[]}});
    await owner.addCookies([{name:'yourwiki_v2_session',value:ownerSession.token,url:origin}]);
    await owner.addInitScript(() => {
      localStorage.setItem('yourwiki.layout.file-sidebar','{"open":false}');
      localStorage.setItem('yourwiki.onboarding.owner','{"disabled":true,"seen":{}}');
    });
    const upload = await owner.request.post(base,{headers:{origin:publicUrl,'x-csrf-token':ownerSession.csrf},data:{
      name:'SDK bytes.bin',contentType:'application/octet-stream',data:payload.toString('base64'),
    }});
    expect(upload.ok(), await upload.text()).toBe(true);
    const {id:attachmentId} = await upload.json();
    const downloadUrl = base + '/' + attachmentId + '/content';
    const page = await owner.newPage();
    await page.route('**/api/**', async route => {
      if (['GET','HEAD'].includes(route.request().method())) return route.continue();
      await route.fulfill({response:await route.fetch({headers:{...route.request().headers(),origin:publicUrl}})});
    });
    await page.route('**/api/documents/'+id+'/visit',route=>route.fulfill({status:204}));
    await page.goto(origin + '/documents/' + id);
    await expect(page.getByText('SDK fixture',{exact:true})).toBeVisible();
    const path = page.getByRole('navigation',{name:'File path'});
    for (const [name,folder] of [['Guides','guides'],['Team','team']]) {
      await path.getByRole('link',{name,exact:true}).click();
      await expect(page).toHaveURL(origin+'/folders/'+folder);
      await page.goBack();
      await expect(path).toBeVisible();
    }
    await expect(page.getByText('SDK fixture',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Full screen',exact:true}).click();
    const fullEditor=page.locator('.editor-fullscreen');
    await expect(fullEditor).toBeVisible();
    await fullEditor.getByRole('button',{name:'File information'}).click();
    await expect(page.getByRole('dialog',{name:'File information'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(fullEditor).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.editor-fullscreen')).toHaveCount(0);
    await page.getByRole('button',{name:'File settings'}).click();
    await expect(page.getByRole('dialog',{name:'Settings: SDK document.md'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const rename = page.getByRole('button',{name:'Rename file'});
    await expect(rename).toHaveClass(/\byws-button\b/);
    for (const [name, viewport] of Object.entries({desktop:{width:1440,height:900},phone:{width:390,height:844}})) {
      await page.setViewportSize(viewport);
      await rename.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await expect(rename).toBeFocused();
      const bounds = await rename.boundingBox();
      expect(bounds.width).toBeGreaterThanOrEqual(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({path:testInfo.outputPath(name+'.png')});
      await testInfo.attach('light '+name+' rename focus',{path:testInfo.outputPath(name+'.png'),contentType:'image/png'});
      await page.keyboard.press('Enter');
      await expect(page.getByRole('textbox',{name:'File name'})).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(rename).toBeFocused();
    }
    const masthead = page.locator('.document-masthead');
    expect((await masthead.boundingBox()).height).toBeLessThan(80);
    await rename.click();
    const longTitle = 'План релиза и критерии приёмки для редактора Markdown.md';
    await page.getByRole('textbox',{name:'File name'}).fill(longTitle);
    await page.getByRole('button',{name:'Save name'}).click();
    const heading = masthead.getByRole('heading',{name:longTitle});
    await expect(heading).toBeVisible();
    for (const width of [320,390,768,1440]) {
      await page.setViewportSize({width,height:844});
      const titleBox=await rename.locator('.document-title-text').boundingBox();
      const pencil=await rename.locator('svg').boundingBox();
      const actions=await masthead.locator('.document-header-actions').boundingBox();
      const button=await rename.boundingBox();
      expect(titleBox.x+titleBox.width+4).toBeLessThanOrEqual(pencil.x);
      expect(button.x+button.width+2).toBeLessThanOrEqual(actions.x);
      expect(actions.x+actions.width).toBeLessThanOrEqual(width);
    }
    const sidebar = page.getByRole('complementary',{name:'File sidebar'});
    const showSidebar = page.getByRole('button',{name:'Show file sidebar'});
    const info = page.getByRole('dialog',{name:'File information'});
    await page.getByRole('button',{name:'File information',exact:true}).click();
    await expect(info.getByText('Your access')).toBeVisible();
    await expect(info.getByText('External changes',{exact:true})).toBeVisible();
    await expect(info.getByText('Recovery copies',{exact:true})).toBeVisible();
    await page.screenshot({path:testInfo.outputPath('document-info.png')});
    await page.keyboard.press('Escape');
    await expect(info).toHaveCount(0);
    await showSidebar.click();
    await expect(sidebar).toBeVisible();
    await expect(page.getByText('External changes',{exact:true})).toBeHidden();
    await expect(page.getByText('Recovery copies',{exact:true})).toBeHidden();
    await sidebar.getByText('Attachments',{exact:true}).click();
    const link = sidebar.getByRole('link',{name:'Download',exact:true});
    await expect(link).toBeVisible();
    const download = page.waitForEvent('download');
    await link.click();
    const downloaded = await download;
    expect(await readFile(await downloaded.path())).toEqual(payload);
    expect(keys).toEqual([expect.stringMatching(/^[a-f0-9]{62}$/)]);

    const readerSession = createSession(db, 'reader');
    reader = await browser.newContext({locale:'en-US',storageState:{cookies:[],origins:[]}});
    await reader.addCookies([{name:'yourwiki_v2_session',value:readerSession.token,url:origin}]);
    expect((await reader.request.get(base)).status()).toBe(200);
    const denied = await reader.request.get(downloadUrl);
    expect(denied.status()).toBe(403);
    const outsiderSession = createSession(db, 'outsider');
    expect((await reader.request.get(downloadUrl,{headers:{cookie:'yourwiki_v2_session='+outsiderSession.token}})).status()).toBe(404);
    expect(keys.length).toBe(1);

    const {digest} = db.prepare('SELECT digest FROM content_attachments WHERE id=?').get(attachmentId);
    await rm(await storage.localFile(digest));
    expect((await owner.request.get(downloadUrl)).status()).toBe(503);
  } finally {
    LocalStorage.prototype.get = originalGet;
    try { await reader?.close(); await owner?.close(); }
    finally { await app.close(); db.close(); await rm(root,{recursive:true,force:true}); }
  }
});
