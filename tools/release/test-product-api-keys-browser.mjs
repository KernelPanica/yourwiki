import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:net';
import {chromium} from '../../../YourSpace/node_modules/playwright/index.mjs';
import {buildApp} from '../../apps/server/src/app.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
const root=await mkdtemp(join(tmpdir(),'wiki-key-browser-')),evidence=resolve('evidence/wiki-local-api-keys');await mkdir(evidence,{recursive:true});
const db=(await openDatabase(join(root,'database.sqlite3')));(await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga');INSERT INTO groups(id,name) VALUES('g','Group');INSERT INTO resources(id,kind,owner_id,group_id) VALUES('doc','document','admin','g');"));
(await db.prepare("INSERT INTO documents(id,title,format,local_revision,created_at) VALUES('doc','Browser document','txt',1,?)").run(Date.now()));(await db.prepare("INSERT INTO document_versions(document_id,revision,digest,size,author_id,created_at) VALUES('doc',1,?,3,'admin',?)").run('a'.repeat(64),Date.now()));
const reservation=createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));const port=reservation.address().port;await new Promise(r=>reservation.close(r));
const session=(await createSession(db,'admin')),storage=await BlobStore.open(join(root,'store')),app=(await buildApp({database:db,storage,publicUrl:'http://127.0.0.1:'+port,siteProducts:{fetch:async()=>new Response('{}',{status:503})}}));let browser;
try{
 const address=await app.listen({host:'127.0.0.1',port});
 browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});const context=await browser.newContext({viewport:{width:1280,height:900}});await context.addCookies([{name:'yourwiki_v2_session',value:session.token,url:address}]);
 const page=await context.newPage();await page.goto(address+'/API');await page.getByRole('heading',{name:'Ключи API',exact:true}).waitFor();
 assert.equal(await page.locator('link[rel="stylesheet"]').count(),1);await page.locator('input[name="label"]').fill('Browser integration');await page.locator('input[name="expiresAt"]').fill('2099-01-01T00:00');
 const [submitted]=await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'Выдать ключ',exact:true}).click()]);assert.equal(submitted.status(),200,await page.locator('body').innerText());const token=await page.getByRole('textbox',{name:'Новый ключ',exact:true}).inputValue();assert.match(token,/^ywiki_[A-Za-z0-9_-]{43}$/);
 const accepted=await context.request.get(address+'/api/external/v1/documents/doc',{headers:{authorization:'Bearer '+token}});assert.equal(accepted.status(),200);assert.equal((await accepted.json()).title,'Browser document');
 await page.screenshot({path:join(evidence,'issued-desktop.png'),fullPage:true});await page.goto(address+'/API');await page.reload();assert.equal(await page.getByRole('textbox',{name:'Новый ключ',exact:true}).count(),0);
 await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:join(evidence,'list-mobile.png'),fullPage:true});
 await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'Отозвать',exact:true}).click()]);await page.getByText('Отозван',{exact:false}).waitFor();const denied=await context.request.get(address+'/api/external/v1/documents/doc',{headers:{authorization:'Bearer '+token}});assert.equal(denied.status(),401);await page.screenshot({path:join(evidence,'revoked-mobile.png'),fullPage:true});
 console.log('PASS actual Wiki HTTP UI/CSS/form issue/one-time display/metadata read/reload/revoke, 1280px+390px; local session seeded, no live OIDC provider.');
}finally{await browser?.close();await app.close();(await db.close());await rm(root,{recursive:true,force:true});}
