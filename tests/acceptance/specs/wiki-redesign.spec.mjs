import {test, expect} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BlobStore} from '../../../apps/server/src/storage/blobs.ts';
import {JobQueue} from '../../../apps/server/src/jobs.ts';
import {DocumentService} from '../../../apps/server/src/documents.ts';
import {buildApp} from '../../../apps/server/src/app.ts';
import {openDatabase} from '../../../apps/server/src/database.ts';
import {createSession} from '../../../apps/server/src/auth/sessions.ts';

async function withWikiFixture(run){
  const directory=await mkdtemp(join(tmpdir(),'wiki-wk-'));
  const storage=await BlobStore.open(directory);
  const db=openDatabase(':memory:');
  const publicUrl='http://127.0.0.1:3100';
  const app=buildApp({
    database:db,storage,publicUrl,
    webRoot:fileURLToPath(new URL('../../../apps/web/dist/',import.meta.url)),
    siteProducts:{fetch:async()=>Response.json({products:[]})},
  });
  try{
    db.exec(`INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES
      ('wk-member','wk-member','WK Member','!','member'),
      ('wk-owner','wk-owner','WK Owner','!','member'),('wk-admin','wk-admin','WK Admin','!','giga');
      INSERT INTO groups(id,name) VALUES('wk-private','WK Private'); INSERT INTO memberships VALUES('wk-owner','wk-private');`);
    const document=await new DocumentService(db,storage).create({
      localOnly:true,userId:'wk-owner',groupId:'wk-private',parentId:null,title:'Private note.md',format:'md',
    },(async function*(){yield Buffer.from('# Запуск команды\n\nРабочая инструкция для нового участника команды. Здесь собраны шаги, которые помогут подготовить доступы и начать работу без лишних встреч.\n\n## Перед первым днём\n\n- Проверьте приглашение в YourSpace.\n- Откройте каталог команды и найдите своего наставника.\n- Прочитайте правила работы с документами.\n\n## Доступы и ответственность\n\n| Сервис | Кто помогает | Когда нужен |\n| --- | --- | --- |\n| YourWiki | Наставник | Документы и решения |\n| YourTask | Руководитель | Задачи команды |\n\n> Если доступ закрыт, отправьте администратору постоянную ссылку на документ.\n\n## Первый результат\n\nВыберите небольшую задачу с наставником. Обсудите результат на следующей встрече команды и обновите эту инструкцию, если заметили неточности.\n\n```sh\nnpm run build\n```');})());
    // Publish a real fixture preview so Recent sees an available document.
    const artifact=await storage.put((async function*(){yield Buffer.from('<h1>Команда</h1>');})(),{maxBytes:1024});
    const claim=new JobQueue(db).claim(Date.now(),30000,'preview.prepare');
    await new DocumentService(db,storage).publish(claim,{schemaVersion:1,documentId:document.documentId,revision:1,sourceDigest:document.blob.digest,converterVersion:'preview-v2',kind:'document',primary:'index.html',artifacts:[{...artifact,name:'index.html',mimeType:'text/html'}]});
    const origin=await app.listen({host:'127.0.0.1',port:0});
    const admin=createSession(db,'wk-admin');
    await run(origin,document.documentId,createSession(db,'wk-member').token,createSession(db,'wk-owner').token,{
      cookie:'yourwiki_v2_session='+admin.token,origin:publicUrl,'x-csrf-token':admin.csrf,
    });
  }finally{
    try{await app.close();}finally{db.close();await rm(directory,{recursive:true,force:true});}
  }
}


test('document redesign evidence and real persistence',async({browser})=>{
 await withWikiFixture(async(origin,id,_member,owner)=>{
 const context=await browser.newContext({locale:'en-US',hasTouch:true});
 await context.addCookies([{name:'yourwiki_v2_session',value:owner,url:origin}]);
 await context.addInitScript(()=>{localStorage.setItem('yourwiki.layout.file-sidebar',JSON.stringify({open:false}));localStorage.setItem('yourwiki.onboarding.wk-owner',JSON.stringify({disabled:true,seen:{}}));});
 const page=await context.newPage();

 await page.route('**/api/**',async route=>{
  if(['GET','HEAD'].includes(route.request().method()))return route.continue();
  await route.fulfill({response:await route.fetch({headers:{...route.request().headers(),origin:'http://127.0.0.1:3100'}})});
 });
 await page.goto(origin+'/documents/'+id);
 await expect(page.getByRole('button',{name:'Edit',exact:true})).toBeVisible();
 await expect(page.locator('.markdown-preview h1')).toBeVisible();
 for(const width of [360,768,1440]){
  await page.setViewportSize({width,height:960});
  for(const theme of ['light','dark']){
   await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
   await page.screenshot({path:'/tmp/yw-redesign/wiki/'+(process.env.EVIDENCE_PHASE||'before')+'-'+width+'-'+theme+'.png',fullPage:true});
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  }
 }
 await page.getByRole('button',{name:'Rename file',exact:true}).focus();
 await page.keyboard.press('Enter');
 await page.getByRole('textbox',{name:'File name',exact:true}).fill('Команда · первые шаги.md');
 await page.getByRole('textbox',{name:'File name',exact:true}).press('Enter');
 await expect(page.getByRole('heading',{name:'Команда · первые шаги.md',exact:true})).toBeVisible();
 expect(page.url()).toBe(origin+'/documents/'+id);
 const before=await page.locator('.telegraph-paper:not([hidden])').boundingBox();
 await page.getByRole('button',{name:'File information',exact:true}).click();
 await page.screenshot({path:'/tmp/yw-redesign/wiki/'+(process.env.EVIDENCE_PHASE||'before')+'-information.png',fullPage:true});
 await expect(page.getByRole('dialog',{name:'File information'})).toBeVisible();
 const after=await page.locator('.telegraph-paper:not([hidden])').boundingBox();
 expect(after).toEqual(before);
 await page.keyboard.press('Escape');
 await expect(page.getByRole('button',{name:'File information',exact:true})).toBeFocused();
 await page.getByRole('button',{name:'Edit',exact:true}).click();
 const source=page.getByRole('textbox',{name:'Markdown source'});
 await expect(source).toBeVisible();
 for(const width of [360,768,1440]){
  await page.setViewportSize({width,height:960});
  for(const theme of ['light','dark']){
   await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
   await page.screenshot({path:'/tmp/yw-redesign/wiki/'+(process.env.EVIDENCE_PHASE||'before')+'-edit-'+width+'-'+theme+'.png',fullPage:true});
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  }
 }
 await source.fill('# Согласованный план\n\nОбновлено после встречи команды.');
 await expect.poll(async()=>{const r=await context.request.get(origin+'/api/documents/'+id+'/text');return (await r.json()).source;}).toContain('Обновлено после встречи');
 await page.getByRole('button',{name:'View mode',exact:true}).click();
 await page.getByRole('button',{name:'Code + preview',exact:true}).click();
 await expect(page.locator('.github-md-split')).toBeVisible();
 await page.screenshot({path:'/tmp/yw-redesign/wiki/'+(process.env.EVIDENCE_PHASE||'before')+'-split.png',fullPage:true});
 await page.getByRole('button',{name:'Full screen',exact:true}).click();
 await expect(page.locator('.editor-fullscreen')).toBeVisible();
 await expect(page.getByRole('button',{name:'Exit full screen',exact:true})).toBeFocused();
 await page.screenshot({path:'/tmp/yw-redesign/wiki/'+(process.env.EVIDENCE_PHASE||'before')+'-fullscreen.png',fullPage:true});
 for(let i=0;i<12;i++){await page.keyboard.press('Tab');expect(await page.evaluate(()=>!!document.activeElement?.closest('.editor-fullscreen'))).toBeTruthy();}
 await page.keyboard.press('Escape');
 await expect(page.locator('.editor-fullscreen')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Full screen',exact:true})).toBeFocused();
 await page.reload();
 await expect(page.locator('.markdown-preview h1')).toHaveText('Согласованный план');
 await expect(page.getByRole('heading',{name:'Команда · первые шаги.md',exact:true})).toBeVisible();
 await context.close();
 });
});
