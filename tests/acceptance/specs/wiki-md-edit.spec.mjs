import {test, expect} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../../../apps/server/src/database.ts';
import {BlobStore} from '../../../apps/server/src/storage/blobs.ts';
import {DocumentService} from '../../../apps/server/src/documents.ts';
import {buildApp} from '../../../apps/server/src/app.ts';
import {createSession} from '../../../apps/server/src/auth/sessions.ts';

const publicUrl = 'http://127.0.0.1:3100';
const markdown = [
  '# Draft', '',
  '[Example](https://example.com) **bold text** *italic text* ~~struck text~~ <u>underlined text</u>', '',
  '```js', 'const answer = 42;', '```', '',
  '<details>', '<summary>More details</summary>', '', 'Hidden content', '', '</details>', '',
  '- One', '- Two', '',
  '| Name | Value |', '| --- | --- |', '| A | B |', '',
].join('\n');

test('Markdown split preview and autosave survive reload', async ({browser}, testInfo) => {
  const root = await mkdtemp(join(tmpdir(), 'wiki-md-edit-'));
  const storage = await BlobStore.open(root);
  const db = openDatabase(':memory:');
  const app = buildApp({database:db, storage, publicUrl,
    webRoot:fileURLToPath(new URL('../../../apps/web/dist/', import.meta.url)),
    siteProducts:{fetch:async()=>Response.json({products:[]})},
  });
  let context;
  let releaseFirstSave;
  const firstSaveStarted = new Promise(resolve=>{ releaseFirstSave = resolve; });
  try {
    db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('owner','owner','Owner','!','giga'); INSERT INTO groups(id,name) VALUES('group','Test group')");
    const created = await new DocumentService(db,storage).create({localOnly:true,userId:'owner',groupId:'group',parentId:null,title:'Markdown.md',format:'md'},
      (async function*(){yield Buffer.from('# Initial');})());
    const id = created.documentId;
    db.prepare('UPDATE documents SET published_revision=1 WHERE id=?').run(id);
    const origin = await app.listen({host:'127.0.0.1',port:0});
    const session = createSession(db,'owner');
    context = await browser.newContext({locale:'en-US',viewport:{width:1440,height:900}});
    await context.addCookies([{name:'yourwiki_v2_session',value:session.token,url:origin}]);
    await context.addInitScript(() => {
      localStorage.setItem('yourwiki.layout.file-sidebar','{"open":false}');
      localStorage.setItem('yourwiki.onboarding.owner','{"disabled":true,"seen":{}}');
    });
    const page = await context.newPage();
    let beginFirstSave;
    const saveStarted = new Promise(resolve=>{beginFirstSave=resolve;});
    let delaySave = true;
    await page.route('**/api/**', async route => {
      if (['GET','HEAD'].includes(route.request().method())) return route.continue();
      if (delaySave && route.request().method()==='PUT' && route.request().url().endsWith('/text')) {
        delaySave=false;
        beginFirstSave();
        await firstSaveStarted;
      }
      await route.fulfill({response:await route.fetch({headers:{...route.request().headers(),origin:publicUrl}})});
    });
    await page.route('**/api/documents/'+id+'/visit',route=>route.fulfill({status:204}));
    await page.goto(origin+'/documents/'+id);
    await expect(page.getByText('Initial',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Edit',exact:true}).click();
    await expect(page.locator('.text-editor-toolbar [role=group]')).toHaveCount(0);
    const tools=page.locator('.md-compact-bar');
    await expect(tools).toBeVisible();
    await expect(page.locator('.github-md-tabs')).toHaveCount(0);
    const insert=tools.getByRole('button',{name:'Insert',exact:true});
    await insert.click();
    await expect(tools.getByText('Saved replies',{exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    await tools.getByRole('button',{name:'View mode'}).click();
    await tools.getByRole('button',{name:'Code + preview',exact:true}).click();
    const editor = page.getByRole('textbox',{name:'Markdown source'});
    await editor.fill(markdown);
    await saveStarted;
    const updatedMarkdown = markdown+'\nUpdated while saving\n';
    await editor.fill(updatedMarkdown);
    releaseFirstSave();
    const preview = page.locator('.github-md-panes .markdown-preview');
    await expect(preview.getByRole('heading',{name:'Draft'})).toBeVisible();
    await expect(preview.getByRole('link',{name:'Example'})).toHaveAttribute('href','https://example.com');
    await expect(preview.locator('strong')).toHaveText('bold text');
    await expect(preview.locator('em')).toHaveText('italic text');
    await expect(preview.locator('s,del')).toHaveText('struck text');
    await expect(preview.locator('u')).toHaveText('underlined text');
    await expect(preview.locator('pre code')).toContainText('const answer = 42;');
    await expect(preview.locator('details summary')).toHaveText('More details');
    await preview.locator('details summary').click();
    await expect(preview.getByText('Hidden content')).toBeVisible();
    await expect(preview.locator('ul li')).toHaveCount(2);
    await expect(preview.locator('table tbody tr')).toHaveCount(1);
    await expect.poll(async()=>{
      const response=await context.request.get(origin+'/api/documents/'+id+'/text');
      return (await response.json()).source;
    },{timeout:10000}).toBe(updatedMarkdown);
    const invalid=page.waitForEvent("filechooser");
    await insert.click();
    await tools.getByRole("button",{name:"Upload image"}).click();
    await (await invalid).setFiles({name:"invalid.png",mimeType:"image/png",buffer:Buffer.from("not an image")});
    await expect(page.getByRole("alert").filter({hasText:"Image format is not supported"})).toBeVisible();
    const fileChooser = page.waitForEvent('filechooser');
    await insert.click();
    await tools.getByRole('button',{name:'Upload image'}).click();
    await (await fileChooser).setFiles({
      name:'pixel.png', mimeType:'image/png',
      buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQMAAAAl21bKAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAADUExURf8AABniCTcAAAAHdElNRQfqDAMTFTSkL98jAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTEyLTAzVDE5OjIxOjUyKzAwOjAwND2TGwAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMi0wM1QxOToyMTo1MiswMDowMEVgK6cAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTItMDNUMTk6MjE6NTIrMDA6MDASdQp4AAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg==','base64'),
    });
    const image = preview.locator('img[alt="pixel.png"]');
    await expect(image).toBeVisible();
    await expect(image).toHaveJSProperty('naturalWidth',1);
    const imageUrl = await image.getAttribute('src');
    const file=page.waitForEvent('filechooser');
    await insert.click();
    await tools.getByRole('button',{name:'Attach file'}).click();
    const bytes=Buffer.from('test attachment');
    await (await file).setFiles({name:'notes.txt',mimeType:'text/plain',buffer:bytes});
    const link=preview.getByRole('link',{name:'notes.txt'});
    await expect(link).toBeVisible();
    const fileUrl=await link.getAttribute('href');
    expect(fileUrl).toMatch(/\/attachments\/[^/]+\/content$/);
    const savedMarkdown=updatedMarkdown+'![pixel.png]('+imageUrl+')\n[notes.txt]('+fileUrl+')\n';
    await expect.poll(async()=>{
      const response=await context.request.get(origin+'/api/documents/'+id+'/text');
      return (await response.json()).source;
    },{timeout:10000}).toBe(savedMarkdown);
    await page.evaluate(()=>{ document.querySelectorAll('*').forEach(element=>{element.scrollTop=0;}); window.scrollTo(0,0); });
    await page.screenshot({path:testInfo.outputPath('md-split-desktop.png')});
    await page.getByRole('button',{name:'Done',exact:true}).click();
    await expect(page.getByRole('button',{name:'Edit',exact:true})).toBeVisible();
    await page.reload();
    await expect(page.getByText('underlined text')).toBeVisible();
    await expect(page.locator('.markdown-preview img[alt="pixel.png"]')).toBeVisible();
    const restored=page.locator('.markdown-preview').getByRole('link',{name:'notes.txt'});
    await expect(restored).toHaveAttribute('href',fileUrl);
    const download=await context.request.get(new URL(fileUrl,origin).href);
    expect(download.ok()).toBe(true);
    expect(await download.body()).toEqual(bytes);
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:testInfo.outputPath('md-document-phone.png')});
    await page.getByRole('button',{name:'Edit',exact:true}).click();
    await expect.poll(()=>page.getByRole('textbox',{name:'Markdown source'}).evaluate(el=>Array.from(el.querySelectorAll('.cm-line'),line=>line.textContent).join('\n'))).toBe(savedMarkdown);
  } finally {
    releaseFirstSave?.();
    await context?.close();
    await app.close();
    db.close();
    await rm(root,{recursive:true,force:true});
  }
});
