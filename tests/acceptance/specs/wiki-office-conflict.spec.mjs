import {test, expect} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildApp} from '../../../apps/server/src/app.ts';
import {createSession} from '../../../apps/server/src/auth/sessions.ts';
import {openDatabase} from '../../../apps/server/src/database.ts';
import {DocumentService} from '../../../apps/server/src/documents.ts';
import {BlobStore} from '../../../apps/server/src/storage/blobs.ts';

const viewports = {desktop:{width:1440,height:900},phone:{width:390,height:844}};
for (const [device,viewport] of Object.entries(viewports)) test(`WK-01 OnlyOffice keeps the editing frame open and announces a source conflict on ${device}`, async ({browser}, testInfo) => {
  const directory = await mkdtemp(join(tmpdir(), 'wk-office-'));
  const storage = await BlobStore.open(directory);
  const db = await openDatabase(':memory:');
  const officeOrigin = 'https://office.example.test';
  const app = await buildApp({
    database:db, storage, office:{engine:'onlyoffice',publicUrl:officeOrigin},
    webRoot:process.env.WIKI_ACCEPTANCE_DIST??fileURLToPath(new URL('../../../apps/web/dist/',import.meta.url)),
    siteProducts:{fetch:async()=>Response.json({products:[]})},
  });
  let context;
  try {
    await db.exec(`INSERT INTO users(id,username,display_name,password_hash,admin_role)
      VALUES('office-user','office-user','Office User','!','giga');
      INSERT INTO groups(id,name) VALUES('office-group','Office Group');`);
    const created = await new DocumentService(db,storage).create({
      localOnly:true,userId:'office-user',groupId:'office-group',parentId:null,title:'Conflict fixture.docx',format:'docx',
    },(async function*(){yield Buffer.from('Office conflict fixture');})());
    const origin = await app.listen({host:'127.0.0.1',port:0});
    context = await browser.newContext({locale:'en-US',colorScheme:'light',viewport,storageState:{cookies:[],origins:[]}});
    await context.addCookies([{name:'yourwiki_v2_session',value:(await createSession(db,'office-user')).token,url:origin}]);
    await context.addInitScript(() => localStorage.setItem('yourwiki.onboarding.office-user','{"disabled":true,"seen":{}}'));
    const page = await context.newPage();
    const sessionId = 'office-test-room', documentId = created.documentId;
    const frameUrl = officeOrigin+'/office-frame?'+new URLSearchParams({WOPISrc:origin+'/wopi/files/'+sessionId});
    let conflict = false, frameLoads = 0;
    await page.route('**/api/documents/'+documentId+'/visit',route=>route.fulfill({status:204}));
    await page.route('**/api/documents/'+documentId+'/office-opening',route=>route.fulfill({json:{
      engine:'onlyoffice',sessionId,accessToken:'A'.repeat(43),expiresAt:Date.now()+60000,baseRevision:1,write:true,export:false,actionUrl:frameUrl,
    }}));
    await page.route('**/api/office/'+sessionId+'/status',route=>route.fulfill({json:{
      sessionId,documentId,expired:false,changed:false,write:!conflict,export:false,recovery:false,
      errorCode:conflict?'CONFLICT':null,
    }}));
    // Only the external editor frame and its status are synthetic. Wiki renders the
    // real editor chrome and receives postMessage from the selected iframe origin.
    await page.route(frameUrl,route=>{
      frameLoads++;
      return route.fulfill({contentType:'text/html',body:`<!doctype html><title>Office frame fixture</title>
        <textarea aria-label="Unsaved editor text"></textarea><script>
          const send = (MessageId, Values={}) => parent.postMessage({MessageId,Values}, ${JSON.stringify(origin)});
          document.querySelector('textarea').addEventListener('input',()=>send('Edit_Notification'));
          send('App_LoadingStatus',{Status:'Document_Loaded'});
        </script>`});
    });
    try {
      await page.goto(origin+'/documents/'+documentId);
      const input = page.frameLocator('iframe.office-frame').getByRole('textbox',{name:'Unsaved editor text'});
      await input.fill('My unsaved changes');
      await expect(page.getByText('Unsaved changes',{exact:true})).toBeVisible();
      conflict = true;
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      const notice = page.locator('[data-office-source-conflict="true"]');
      await expect(notice).toBeVisible({timeout:8000});
      await expect(notice).toHaveAttribute('role','alert');
      await expect(input).toHaveValue('My unsaved changes');
      await expect(notice).toBeInViewport();
      await testInfo.attach('light '+device+' Office conflict', {body:await page.screenshot(),contentType:'image/png'});
      expect(frameLoads).toBe(1);
    } finally { await page.close({runBeforeUnload:false}); }
  } finally {
    try { await context?.close(); } finally {
      try { await app.close(); } finally {
        await db.close();
        await rm(directory,{recursive:true,force:true});
      }
    }
  }
});
