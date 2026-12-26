import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium,expect} from '../../../YourSpace/node_modules/@playwright/test/index.mjs';
import {buildApp} from '../../apps/server/src/app.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {DocumentService} from '../../apps/server/src/documents.ts';
import {PreviewWorker} from '../../apps/server/src/worker/preview-worker.ts';

const directory=await mkdtemp('/tmp/wiki-session-browser-');
const origin='https://wiki.example.test';
const db=(await openDatabase(':memory:'));
const storage=await BlobStore.open(resolve(directory,'storage'));
const app=(await buildApp({database:db,storage,publicUrl:origin,webRoot:process.env.WIKI_WEB_ROOT||resolve('apps/web/dist')}));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium'});
try{
  (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('editor','editor','Editor','!','giga');INSERT INTO groups(id,name) VALUES('g','Editors');INSERT INTO memberships VALUES('editor','g')"));
  const cookie='yourwiki_v2_session='+(await createSession(db,'editor')).token;
  const created=await new DocumentService(db,storage).create({
    localOnly:true,userId:'editor',groupId:'g',parentId:null,title:'Browser heartbeat.md',format:'md',
  },(async function*(){yield Buffer.from('Initial stored Markdown.');})());
  assert.equal(await new PreviewWorker(db,storage).runOnce(),'published');
  const page=await browser.newPage({locale:'en-US',viewport:{width:390,height:720}});
  await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin});
  await page.clock.install();
  let requests=0,saves=0,deadline=0,providerRevoked=false,writingUnavailable=false,accountUnavailable=true;
  await page.route(origin+'/**',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.pathname==='/api/account'&&accountUnavailable)
      return route.fulfill({status:503,json:{code:'SERVER_BUSY'}});
    if(url.pathname.endsWith('/text')&&request.method()==='PUT'&&writingUnavailable)
      return route.fulfill({status:503,json:{code:'SERVER_BUSY'}});
    const response=await app.inject({url:url.pathname+url.search,method:request.method(),
      payload:request.postDataBuffer()??undefined,headers:{...request.headers(),origin,cookie}});
    if(url.pathname==='/api/session/heartbeat'){
      requests++;
      if(providerRevoked)return route.fulfill({status:401,json:{code:'SESSION_REQUIRED'}});
      if(deadline)return route.fulfill({status:503,json:{
        state:'degraded',code:'IDENTITY_UNAVAILABLE',expiresAt:deadline,sessionId:response.json().sessionId,
      }});
    }
    if(url.pathname.endsWith('/text')&&request.method()==='PUT')saves++;
    await route.fulfill({status:response.statusCode,headers:Object.fromEntries(Object.entries(response.headers)
      .filter(([,value])=>typeof value==='string')),body:response.rawPayload});
  });
  const url=origin+'/documents/'+created.documentId;
  await page.goto(url);
  const retry=page.getByRole('button',{name:'Try again',exact:true});
  await expect(retry).toBeVisible();
  await expect(page.getByRole('link',{name:'Sign in with YourSpace'})).toHaveCount(0);
  accountUnavailable=false;
  await retry.click();
  await expect.poll(()=>requests).toBe(1);
  await page.getByRole('button',{name:'Edit',exact:true}).click();
  const editor=page.locator('.cm-content');
  await expect(editor).toHaveText('Initial stored Markdown.');
  deadline=await page.evaluate(()=>Date.now()+9000);
  await page.clock.runFor(5500);
  const banner=page.locator('.yws-banner--error');
  await expect(banner).toBeVisible();
  await editor.fill('Saved before deadline');
  await page.clock.runFor(1350);
  await expect.poll(()=>saves).toBe(1);
  await expect(page.getByText('Saved locally',{exact:true})).toBeVisible();

  writingUnavailable=true;
  await editor.fill('Unsaved text for copying');
  const remaining=await page.evaluate(end=>end-Date.now(),deadline);
  await page.clock.fastForward(Math.max(100,remaining+100));
  await expect(editor).toBeEditable();
  providerRevoked=true;
  await page.clock.runFor(1250);
  await expect(editor).toHaveText('Unsaved text for copying');
  await expect(editor).not.toBeEditable();
  await expect(page).toHaveURL(url);
  await expect(banner.getByRole('link')).toHaveAttribute('target','_blank');
  await page.getByRole('button',{name:'Copy changes',exact:true}).click();
  assert.equal(await page.evaluate(async ()=>(await navigator.clipboard.readText())),'Unsaved text for copying');
  assert.equal(saves,1);
  console.log('PASS Wiki retries a busy account lookup, saves Markdown during grace, and retains a copyable draft after confirmed expiry');
} finally {await browser.close();await app.close();(await db.close());await rm(directory,{recursive:true,force:true});}
