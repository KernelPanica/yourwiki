import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,writeFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import Fastify from 'fastify';import {registerWeb} from '../src/web-routes.ts';import {SiteProducts} from '../src/site-products.ts';
(test('main is canonical and the old dashboard URL redirects with its query intact',async t=>{
 const root=await mkdtemp(join(tmpdir(),'wiki-main-route-'));await writeFile(join(root,'index.html'),'<html><head></head><body><div id="root"></div></body></html>');await writeFile(join(root,'manifest.json'),'{"assets":{}}');
 const sites=new SiteProducts('https://space.test','https://wiki.test',{fetch:async()=>{throw Error('offline');}}),app=Fastify();registerWeb(app,root,undefined,sites);t.after(async()=>{await app.close();await sites.close();await rm(root,{recursive:true,force:true});});
 assert.equal((await app.inject('/main')).statusCode,200);
 const old=await app.inject('/dashboard?from=bookmark');assert.equal(old.statusCode,308);assert.equal(old.headers.location,'/main?from=bookmark');assert.equal((await app.inject({method:'HEAD',url:'/dashboard'})).headers.location,'/main');
}));
