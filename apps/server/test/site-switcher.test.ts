import {studioIconPath} from '@yourworkspace/shell-ui';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {SiteProducts} from '../src/site-products.ts';
import {siteSwitcher} from '../src/site-switcher.ts';
import {registerWeb} from '../src/web-routes.ts';
const space='https://space.test',wiki='https://wiki.test';
const product=(id:string,name:string,url='https://'+id+'.test/')=>({id,name,url,logo:space+'/static/'+id+'.svg',description:{ru:'Документы '+name,en:'Documents '+name}});
const data={products:[product('yourwiki','YourWiki'),product('yourtask','YourTask'),product('yourspace','YourSpace'),product('yourdash','YourDash'),product('yourmail','YourMail','')]};
(test('YourSpace first, connected sites alphabetical, disconnected and unsafe addresses excluded',async()=>{
 const cache=new SiteProducts(space,wiki,{fetch:async()=>Response.json({products:[...data.products,product('bad','Bad','javascript:alert(1)'),{...product('foreign','Foreign'),logo:'https://other.test/logo.svg'}]})});
 assert.deepEqual((await cache.get()).map(p=>p.id),['yourspace','yourdash','yourtask','yourwiki']);await cache.close();
}));
(test('current Wiki has its home link, left-rule hook, check and translated accessible text; one trigger arrow',async()=>{
 const cache=new SiteProducts(space,wiki,{fetch:async()=>Response.json(data)}),products=await cache.get(),html=siteSwitcher(products,space,'ru');
 assert.match(html,/<a class="appswitch-item" data-shell-product-id="yourwiki" data-shell-current="true" href="\/" aria-current="true">/);assert.equal((html.match(/aria-current=/g)??[]).length,1);assert.match(html,/appswitch-check/);assert.match(html,/открыт сейчас/);
 const trigger=html.split('<summary')[1]!.split('</summary>')[0]!;assert.equal((trigger.match(/<svg\b[^>]*class="[^"]*\bappswitch-chevron\b[^"]*"/g)??[]).length,1);assert.match(trigger,/data-wiki-book/);const arrow=studioIconPath("CaretDown");assert.ok(arrow);assert.ok(trigger.includes('d="'+arrow+'"'));
 const css=await readFile(new URL('../../web/src/site-switcher.css',import.meta.url),'utf8');assert.match(css,/::-webkit-details-marker\{display:none\}/);assert.match(css,/::marker\{content:""\}/);assert.match(css,/appswitch-trigger::before\{content:none\}/);assert.match(css,/box-shadow:inset 3px 0 0/);
 assert.match(siteSwitcher(products,space,'en'),/>open now</);assert.match(html,/— открыть список сайтов/);
 const fallback=siteSwitcher([product('yourspace','YourSpace')],space,'ru');assert.match(fallback,/<span class="appswitch-current">YourWiki<\/span>/);assert.match(fallback,/<a class="appswitch-item" data-shell-product-id="yourwiki" data-shell-current="true" href="\/" aria-current="true">/);await cache.close();
}));
(test('outage uses last successful list, refreshes once, and uses fallback before first success',async()=>{
 let now=0,calls=0,fail=false;const cache=new SiteProducts(space,wiki,{clock:()=>now,ttlMs:100,fetch:async()=>{calls++;if(fail)throw Error('offline');return Response.json(data);}});
 const first=await cache.get();await cache.get();assert.equal(calls,1);fail=true;now=101;
 assert.deepEqual(await cache.get(),first);await new Promise(setImmediate);assert.equal(calls,2);await cache.close();
 const offline=new SiteProducts(space,wiki,{fetch:async()=>{throw Error('offline');}});assert.deepEqual((await offline.get()).map(p=>p.id),['yourspace','yourwiki']);await offline.close();
}));
(test('bounded initial timeout returns fallback without surfacing the error',async()=>{
 const cache=new SiteProducts(space,wiki,{timeoutMs:10,fetch:async(_u,o)=>new Promise((_,reject)=>o!.signal!.addEventListener('abort',()=>reject(Error('timeout'))))});
 assert.equal((await cache.get()).length,2);await cache.close();
}));
(test('HTML escapes remote labels and CSP allows only the configured YourSpace image origin',async t=>{
 const cache=new SiteProducts(space,wiki,{fetch:async()=>Response.json({products:[product('yourwiki','<Wiki>')]})});
 const root=await mkdtemp(join(tmpdir(),'wiki-sites-'));await writeFile(join(root,'index.html'),'<html><head></head><body><div id="root"></div></body></html>');await writeFile(join(root,'manifest.json'),'{"assets":{}}');
 const app=Fastify();registerWeb(app,root,undefined,cache);t.after(async()=>{await app.close();await cache.close();await rm(root,{recursive:true,force:true});});
 const response=await app.inject({url:'/',headers:{'accept-language':'ru'}});assert.equal(response.statusCode,200);assert.match(response.headers['content-security-policy'] as string,/img-src 'self' data: https:\/\/space.test;/);assert.match(response.body,/&lt;Wiki&gt;/);assert.ok(response.body.indexOf('class="appbar"')<response.body.indexOf('id="root"'));assert.match(response.body,/with-appbar/);
 assert.equal((await app.inject('/api/products/logos/yourwiki.svg')).statusCode,200);
}));
(test('public products endpoint uses the same sorted cache without requiring a session',async t=>{
 const {buildApp}=await import('../src/app.ts');let calls=0;
 const app=(await buildApp({publicUrl:wiki,siteProductsOrigin:space,siteProducts:{fetch:async()=>{calls++;return Response.json(data);}}}));t.after(async ()=>(await app.close()));
 const first=await app.inject('/api/products'),second=await app.inject('/api/products');assert.equal(first.statusCode,200);assert.deepEqual(first.json().products.map((p:any)=>p.id),['yourspace','yourdash','yourtask','yourwiki']);assert.deepEqual(first.json(),second.json());assert.equal(calls,1);
}));

test('missing Space configuration and external OIDC never discover another organization',async t=>{
 for(const source of [undefined,space]){
  let calls=0;const sites=new SiteProducts(source,wiki,{standalone:source!==undefined,fetch:async()=>{calls++;throw Error('must not fetch');}});
  assert.deepEqual((await sites.get()).map(p=>p.id),['yourwiki']);assert.equal(calls,0);await sites.close();
 }
 const {buildApp}=await import('../src/app.ts');
 const app=await buildApp({publicUrl:wiki,siteProducts:{fetch:async()=>{throw Error('must not fetch');}}});t.after(()=>app.close());
 assert.deepEqual((await app.inject('/api/products')).json().products.map((p:any)=>p.id),['yourwiki']);
});

test('web page publishes runtime Task migration origins from the trusted catalog',async t=>{
 const cache=new SiteProducts(space,wiki,{fetch:async()=>Response.json(data)});
 const root=await mkdtemp(join(tmpdir(),'wiki-navigation-'));await writeFile(join(root,'index.html'),'<html><head></head><body></body></html>');await writeFile(join(root,'manifest.json'),'{"assets":{}}');
 const app=Fastify();registerWeb(app,root,undefined,cache,{YOURWIKI_PREVIOUS_TASK_ORIGIN:'https://old-task.test'});
 t.after(async()=>{await app.close();await cache.close();await rm(root,{recursive:true,force:true});});
 const response=await app.inject('/');assert.equal(response.statusCode,200);
 assert.match(response.body,/<meta name="yourwiki-current-task-origin" content="https:\/\/yourtask.test">/);
 assert.match(response.body,/<meta name="yourwiki-previous-task-origin" content="https:\/\/old-task.test">/);
 const {taskNavigationMeta}=await import('../src/task-navigation.ts');
 assert.doesNotMatch(taskNavigationMeta(data.products,{}),/previous-task-origin/);
 assert.match(taskNavigationMeta(data.products,{YOURWIKI_PREVIOUS_TASK_ORIGIN:'javascript:alert(1)'}),/previous-task-origin" content=""/);
 assert.match(taskNavigationMeta(data.products,{YOURWIKI_CURRENT_TASK_ORIGIN:'https://explicit-task.test'}),/current-task-origin" content="https:\/\/explicit-task.test"/);
});
