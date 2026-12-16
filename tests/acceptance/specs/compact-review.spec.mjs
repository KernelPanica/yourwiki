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

test('Compact Wiki upload menu fits desktop and phone', async ({browser}, testInfo) => {
  const root = await mkdtemp(join(tmpdir(), 'wiki-md-edit-'));
  const storage = await BlobStore.open(root);
  const db = openDatabase(':memory:');
  const app = buildApp({database:db, storage, publicUrl,
    webRoot:fileURLToPath(new URL('../../../apps/web/dist/', import.meta.url)),
    siteProducts:{fetch:async()=>Response.json({products:[]})},
  });
  let context;
  try {
    db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('owner','owner','Owner','!','giga'); INSERT INTO groups(id,name) VALUES('group','Test group')");
    const created = await new DocumentService(db,storage).create({localOnly:true,userId:'owner',groupId:'group',parentId:null,title:'План выпуска.md',format:'md'},
      (async function*(){yield Buffer.from('# План выпуска\n\n## Подготовка\n\nСверить список изменений и добавить результаты проверки.\n\n- Проверить форму создания карточки\n- Приложить снимки экрана\n- Согласовать дату релиза');})());
    const id = created.documentId;
    db.prepare('UPDATE documents SET published_revision=1 WHERE id=?').run(id);
    const origin = await app.listen({host:'127.0.0.1',port:0});
    const session = createSession(db,'owner');
    context = await browser.newContext({locale:'ru-RU',viewport:{width:1180,height:900}});
    await context.addCookies([{name:'yourwiki_v2_session',value:session.token,url:origin}]);
    await context.addInitScript(() => {
      localStorage.setItem('yourwiki.layout.file-sidebar','{"open":false}');
      localStorage.setItem('yourwiki.onboarding.owner','{"disabled":true,"seen":{}}');
    });
    const page = await context.newPage();
    await page.route('**/api/**', async route => {
      if (['GET','HEAD'].includes(route.request().method())) return route.continue();
      await route.fulfill({response:await route.fetch({headers:{...route.request().headers(),origin:publicUrl}})});
    });
    await page.route('**/api/documents/'+id+'/visit',route=>route.fulfill({status:204}));
    await page.goto(origin+'/documents/'+id);
    await page.getByRole('button',{name:'Редактировать',exact:true}).click();
    const tools=page.locator('.md-compact-bar');
    const insert=tools.getByRole('button',{name:'Вставить',exact:true});
    await expect(insert).toBeVisible();
    for(const [w,t] of [[1180,'light'],[390,'dark']]){
      await page.setViewportSize({width:w,height:w===390?844:850});
      await page.evaluate(t=>document.documentElement.dataset.theme=t,t);
      await page.evaluate(()=>document.fonts.ready);
      await insert.click();
      await expect(tools.getByText('Загрузить изображение')).toBeInViewport();
      await expect(tools.getByText('Прикрепить файл')).toBeInViewport();
      await page.mouse.move(1,1);
      await page.waitForTimeout(300);
      await page.screenshot({path:testInfo.outputPath(t+'.png')});
      await page.keyboard.press('Escape');
    }
  } finally {
    await context?.close();
    await app.close();
    db.close();
    await rm(root,{recursive:true,force:true});
  }
});
