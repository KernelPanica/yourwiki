import {test,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BlobStore} from '../../../apps/server/src/storage/blobs.ts';
import {DocumentService} from '../../../apps/server/src/documents.ts';
import {buildApp} from '../../../apps/server/src/app.ts';
import {openDatabase} from '../../../apps/server/src/database.ts';
import {createSession} from '../../../apps/server/src/auth/sessions.ts';

for(const {name,viewport,theme} of [{name:'desktop',viewport:{width:1440,height:900},theme:'dark'},{name:'mobile',viewport:{width:390,height:844},theme:'light'}]){
 test('WK-02 rename preserves the document URL and reader restrictions on '+name,async({browser},testInfo)=>{
  const directory=await mkdtemp(join(tmpdir(),'wiki-rename-'));
  const db=openDatabase(':memory:');
  const storage=await BlobStore.open(directory);
  const listener=createServer().listen(0,'127.0.0.1');
  await once(listener,'listening');
  const port=listener.address().port;
  await new Promise((resolve,reject)=>listener.close(error=>error?reject(error):resolve()));
  const origin='http://127.0.0.1:'+port;
  const app=buildApp({database:db,storage,publicUrl:origin,webRoot:fileURLToPath(new URL('../../../apps/web/dist/',import.meta.url)),siteProducts:{fetch:async()=>Response.json({products:[]})}});
  let writer,reader;
  try{
   db.exec(`INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES
    ('rename-writer','rename-writer','Rename Writer','!','member'),('rename-reader','rename-reader','Rename Reader','!','member');
    INSERT INTO groups(id,name) VALUES('rename-group','Rename group');
    INSERT INTO memberships VALUES('rename-writer','rename-group'),('rename-reader','rename-group');`);
   const created=await new DocumentService(db,storage).create({localOnly:true,userId:'rename-writer',groupId:'rename-group',parentId:null,title:'Original name.md',format:'md'},(async function*(){yield Buffer.from('Synthetic rename fixture');})());
   db.prepare('UPDATE resources SET inherit_permissions=0,policy=? WHERE id=?').run(JSON.stringify({owner:{read:true,write:true},group:{read:true,write:false}}),created.documentId);
   db.prepare('UPDATE documents SET published_revision=local_revision WHERE id=?').run(created.documentId);
   await app.listen({host:'127.0.0.1',port});
   writer=await browser.newContext({locale:'en-US',viewport,colorScheme:theme,storageState:{cookies:[],origins:[]}});
   reader=await browser.newContext({locale:'en-US',viewport,colorScheme:theme,storageState:{cookies:[],origins:[]}});
   for(const [context,id] of [[writer,'rename-writer'],[reader,'rename-reader']]){
    await context.addCookies([{name:'yourwiki_v2_session',value:createSession(db,id).token,url:origin}]);
    await context.addInitScript(theme=>localStorage.setItem('yourwiki.preferences',JSON.stringify({language:'en',theme,animations:false})),theme);
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
   }
   const url=origin+'/documents/'+created.documentId;
   const page=await writer.newPage();
   await page.goto(url,{waitUntil:'domcontentloaded'});
   await page.getByRole('button',{name:'Rename file',exact:true}).click();
   const field=page.getByRole('textbox',{name:'File name',exact:true});
   await expect(field).toBeFocused();
   await field.fill('Renamed fixture.md');
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   await page.screenshot({path:testInfo.outputPath('rename-'+name+'.png'),fullPage:true});
   const patch=page.waitForResponse(response=>response.url()===origin+'/api/documents/'+created.documentId&&response.request().method()==='PATCH');
   await field.press('Enter');
   const response=await patch;
   expect(response.status()).toBe(200);
   expect(await response.json()).toMatchObject({id:created.documentId,title:'Renamed fixture.md'});
   await expect(page.getByRole('heading',{name:'Renamed fixture.md',exact:true})).toBeVisible();
   expect(page.url()).toBe(url);
   expect(db.prepare('SELECT count(*) n FROM documents').get().n).toBe(1);
   await page.reload({waitUntil:'domcontentloaded'});
   await expect(page.getByRole('heading',{name:'Renamed fixture.md',exact:true})).toBeVisible();
   await page.getByRole('button',{name:'Rename file',exact:true}).click();
   await field.fill('Discarded name.md');
   await field.press('Escape');
   await expect(field).toHaveCount(0);
   await expect(page.getByRole('button',{name:'Rename file',exact:true})).toBeFocused();
   const readerPage=await reader.newPage();
   await readerPage.goto(url,{waitUntil:'domcontentloaded'});
   await expect(readerPage.getByRole('heading',{name:'Renamed fixture.md',exact:true})).toBeVisible();
   await expect(readerPage.getByRole('button',{name:'Rename file',exact:true})).toHaveCount(0);
   assert.equal(db.prepare('SELECT title FROM documents WHERE id=?').get(created.documentId).title,'Renamed fixture.md');
  }finally{
   await writer?.close();await reader?.close();await app.close();db.close();await rm(directory,{recursive:true,force:true});
  }
 });
}
