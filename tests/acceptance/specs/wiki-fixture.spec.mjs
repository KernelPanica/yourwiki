import {test, expect} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BlobStore} from '../../../apps/server/src/storage/blobs.ts';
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
    },(async function*(){yield Buffer.from('Private acceptance fixture');})());
    // Seed a published revision so the ACL test does not depend on a conversion worker.
    db.prepare('UPDATE documents SET published_revision=local_revision WHERE id=?').run(document.documentId);
    const origin=await app.listen({host:'127.0.0.1',port:0});
    const admin=createSession(db,'wk-admin');
    await run(origin,document.documentId,createSession(db,'wk-member').token,createSession(db,'wk-owner').token,{
      cookie:'yourwiki_v2_session='+admin.token,origin:publicUrl,'x-csrf-token':admin.csrf,
    });
  }finally{
    try{await app.close();}finally{db.close();await rm(directory,{recursive:true,force:true});}
  }
}

test('WK-02:AC04 authenticated member without read access receives no text',async({playwright})=>{
  await withWikiFixture(async(origin,id,memberToken,ownerToken)=>{
    const owner=await playwright.request.newContext({extraHTTPHeaders:{cookie:'yourwiki_v2_session='+ownerToken}});
    const member=await playwright.request.newContext({extraHTTPHeaders:{cookie:'yourwiki_v2_session='+memberToken}});
    try{
      const url=origin+'/api/documents/'+id+'/text';
      const allowed=await owner.get(url,{maxRedirects:0});
      expect(allowed.status()).toBe(200);
      expect(await allowed.text()).toContain('Private acceptance fixture');
      const denied=await member.get(url,{maxRedirects:0});
      expect([403,404]).toContain(denied.status());
      expect(await denied.text()).not.toContain('Private acceptance fixture');
    }finally{await member.dispose();await owner.dispose();}
  });
});

test('WK-04:AC03 tips turn off and return through the profile',async({browser})=>{
  await withWikiFixture(async(origin,id,token)=>{
    const context=await browser.newContext({locale:'en-US',storageState:{cookies:[],origins:[]}});
    try{
    await context.addCookies([{name:'yourwiki_v2_session',value:token,url:origin}]);
    const page=await context.newPage();
    const denied=origin+'/documents/'+id;
    const hint=page.getByText(/copy the link below and send it to an administrator/i);
    await page.goto(denied);
    await expect(hint).toBeVisible();
    await expect(page.getByRole('textbox',{name:'Document link'})).toHaveValue(denied);
    await page.getByRole('button',{name:'Turn off tips',exact:true}).click();
    await expect(hint).toHaveCount(0);
    await page.goto(denied);
    await expect(hint).toHaveCount(0);
    await page.goto(origin+'/account');
    const tips=page.getByRole('checkbox',{name:'Show tips when discovering features'});
    await expect(tips).not.toBeChecked();
    await tips.check();
    await page.goto(denied);
    await expect(hint).toBeVisible();
    }finally{await context.close();}
  });
});

test('WK-02 @partial trash hides Wiki metadata and restore returns the same document',async({playwright})=>{
  await withWikiFixture(async(origin,id,_memberToken,ownerToken,adminHeaders)=>{
    const admin=await playwright.request.newContext({baseURL:origin,extraHTTPHeaders:adminHeaders});
    const owner=await playwright.request.newContext({baseURL:origin,extraHTTPHeaders:{cookie:'yourwiki_v2_session='+ownerToken}});
    try{
      const metadata='/api/documents/'+id;
      const initial=await owner.get(metadata);
      expect(initial.status()).toBe(200);
      const {title}=await initial.json();
      const confirmation=await admin.get('/api/admin/trash/confirmation/resource/'+id);
      expect(confirmation.status()).toBe(200);
      const moved=await admin.post('/api/admin/trash/objects/resource/'+id,{
        data:{confirmation:(await confirmation.json()).confirmation},
      });
      expect(moved.status()).toBe(200);
      expect((await owner.get(metadata)).status()).toBe(404);
      const trash=await admin.get('/api/admin/trash');
      expect(trash.status()).toBe(200);
      const entry=(await trash.json()).items.find(item=>item.objectId===id);
      expect(entry?.name).toBe(title);
      const restored=await admin.post('/api/admin/trash/entries/'+entry.id+'/restore');
      expect(restored.status()).toBe(200);
      const final=await owner.get(metadata);
      expect(final.status()).toBe(200);
      expect(await final.json()).toMatchObject({id,title});
    }finally{await owner.dispose();await admin.dispose();}
  });
});

test('WK-03 @replacement invitation endpoints are absent and admins retain permission management',async({playwright})=>{
  await withWikiFixture(async(origin,id,memberToken,_ownerToken,adminHeaders)=>{
    const admin=await playwright.request.newContext({baseURL:origin,extraHTTPHeaders:adminHeaders});
    const member=await playwright.request.newContext({baseURL:origin,extraHTTPHeaders:{cookie:'yourwiki_v2_session='+memberToken}});
    try{
      const options=await admin.get('/api/auth/options');
      expect(options.status()).toBe(200);
      expect(await options.json()).toMatchObject({mode:'yourspace'});
      for(const route of ['/api/invitations','/api/admin/invitations','/api/auth/accept-invitation']){
        expect((await admin.post(route,{data:{},maxRedirects:0})).status()).toBe(404);
      }
      const url='/api/documents/'+id;
      expect((await member.get(url)).status()).toBe(404);
      const grant=await admin.put('/api/admin/users/wk-member/groups',{data:{groups:['wk-private']}});
      expect(grant.status()).toBe(200);
      const aclUrl='/api/admin/resources/'+id+'/acl';
      const acl=await admin.get(aclUrl);
      expect(acl.status()).toBe(200);
      const current=await acl.json();
      const permission=await admin.put(aclUrl,{data:{
        baseEpoch:current.baseEpoch,inheritPermissions:false,exportDisabled:false,
        groupOnly:true,policy:current.effectivePolicy,
        groupPolicies:{'wk-private':{read:true,write:false}},userPolicies:{},
      }});
      expect(permission.status()).toBe(200);
      const metadata=await member.get(url);
      expect(metadata.status()).toBe(200);
      expect(await metadata.json()).toMatchObject({id,capabilities:{write:false}});
      const revoke=await admin.put('/api/admin/users/wk-member/groups',{data:{groups:[]}});
      expect(revoke.status()).toBe(200);
      expect((await member.get(url)).status()).toBe(404);
    }finally{await member.dispose();await admin.dispose();}
  });
});

test('WK-02 Markdown autosave keeps the source editor mounted while its preview regenerates',async({browser})=>{
  await withWikiFixture(async(origin,id,_memberToken,ownerToken)=>{
    const context=await browser.newContext({locale:'en-US',storageState:{cookies:[],origins:[]}});
    try{
      await context.addCookies([{name:'yourwiki_v2_session',value:ownerToken,url:origin}]);
      await context.addInitScript(()=>localStorage.setItem('yourwiki.layout.file-sidebar',JSON.stringify({open:false})));
      const page=await context.newPage();
      // The fixture uses an ephemeral listener with a fixed public CSRF origin.
      await page.route('**/api/**',async route=>{
        if(['GET','HEAD'].includes(route.request().method()))return route.continue();
        await route.fulfill({response:await route.fetch({headers:{...route.request().headers(),origin:'http://127.0.0.1:3100'}})});
      });
      let pendingViews=0,storageChecks=0,documentNavigations=0;
      await page.route('**/api/documents/'+id,async route=>{
        storageChecks++;
        await route.continue();
      });
      page.on('framenavigated',frame=>{if(frame===page.mainFrame())documentNavigations++;});
      // Revision one has a ready preview; the autosaved revision waits for the
      // conversion worker. The text endpoints and change feed remain real.
      await page.route('**/api/documents/'+id+'/view',async route=>{
        const response=await route.fetch(),value=await response.json();
        if(value.document.revision===1){
          value.document.manifestDigest='fixture-preview';
          value.manifest={kind:'document',primary:'index.html',artifacts:[{name:'index.html',digest:'fixture',size:0,mimeType:'text/html'}]};
        }else{
          if(pendingViews++===0)value.document.storagePending=true;
        }
        await route.fulfill({response,json:value});
      });
      await page.goto(origin+'/documents/'+id);
      await page.getByRole('button',{name:'Edit',exact:true}).click();
      const source=page.getByRole('textbox',{name:'Markdown source'});
      await expect(source).toBeVisible();
      const editor=await source.elementHandle();
      await source.fill('First autosaved text');
      const saved=await page.waitForResponse(response=>response.url().endsWith('/documents/'+id+'/text')&&response.request().method()==='PUT');
      expect(saved.status(),await saved.text()).toBe(200);
      await expect.poll(()=>storageChecks).toBeGreaterThan(0);
      await expect.poll(()=>pendingViews).toBeGreaterThan(1);
      await expect(source).toBeVisible();
      expect(await editor.evaluate(node=>node.isConnected)).toBe(true);
      await expect(source).toBeFocused();
      await page.keyboard.press('End');
      await page.keyboard.type(' and continued typing');
      const second=await page.waitForResponse(response=>response.url().endsWith('/documents/'+id+'/text')&&response.request().method()==='PUT');
      expect(second.status()).toBe(200);
      await expect.poll(async()=>{
        const response=await context.request.get(origin+'/api/documents/'+id+'/text');
        return (await response.json()).source;
      }).toBe('First autosaved text and continued typing');
      expect(await editor.evaluate(node=>node.isConnected)).toBe(true);
      expect(documentNavigations).toBe(1);
      await expect(source).toBeFocused();
    }finally{await context.close();}
  });
});
