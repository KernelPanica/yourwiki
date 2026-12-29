import {taskNavigationMeta,type TaskNavigationSettings} from './task-navigation.ts';
import {SiteProducts} from './site-products.ts';
import {siteSwitcher} from './site-switcher.ts';
import {randomBytes} from 'node:crypto';
import {officeUrl} from './office/discovery.ts';
import type { FastifyInstance,FastifyReply,FastifyRequest } from 'fastify';
import { readFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join,resolve } from 'node:path';
import { errorEnvelope } from './errors.ts';
type Asset={type:string;size:number;gzipSize:number;brSize:number};
function encoding(value:string|undefined):'br'|'gzip'|null {
  const weights=new Map((value??'').split(',').map(part=>{const [name,...params]=part.trim().split(';');const quality=params.find(p=>p.trim().startsWith('q='));return [name.trim(),quality?Number(quality.trim().slice(2)):1];}));
  const br=weights.get('br')??0,gzip=weights.get('gzip')??0;
  return br>0&&br>=gzip?'br':gzip>0?'gzip':null;
}
export function registerWeb(app:FastifyInstance,webRoot:string,officePublicUrl?:string,products?:SiteProducts,taskNavigation:TaskNavigationSettings=process.env) {
  products??=new SiteProducts(process.env.YOURWIKI_YOURSPACE_ISSUER,'http://localhost:3100');
  const sites=products,spaceOrigin=' '+sites.origin;
  const officeOrigin=officePublicUrl?' '+officeUrl(officePublicUrl).origin:'';
  app.register(async web=>{
    for(const id of ['yourspace','yourwiki','yourtask','yourdash','yourmail']){
      const svg=await readFile(new URL('./site-logos/'+id+'.svg',import.meta.url));
      web.get('/api/products/logos/'+id+'.svg',async(_request,reply)=>reply.type('image/svg+xml').header('cache-control','public, max-age=86400').send(svg));
    }
    const root=resolve(webRoot);
    const manifest=JSON.parse(await readFile(join(root,'manifest.json'),'utf8')) as {assets:Record<string,Asset>;favicon?:{svg:string;ico:string}};
    for(const [name,asset] of Object.entries(manifest.assets))if(! /^(?:pdf-[a-f0-9]{16}\/(?:cmaps\/|standard_fonts\/|wasm\/|images\/)?)?[a-z0-9][a-z0-9._-]{0,127}$/i.test(name)||!['text/javascript','text/css','font/woff2','font/woff','font/otf','font/ttf','application/octet-stream','application/wasm','image/svg+xml','image/x-icon','image/png','image/gif'].includes(asset.type)||![asset.size,asset.gzipSize,asset.brSize].every(size=>Number.isSafeInteger(size)&&size>=0))throw new Error('Invalid web asset manifest');
    const index=await readFile(join(root,'index.html'));
    for(const extension of ['svg','ico'] as const){const name=manifest.favicon?.[extension];if(name&&Object.hasOwn(manifest.assets,name))web.get('/favicon.'+extension,async(_request,reply)=>reply.redirect('/assets/'+name));}
    web.get<{Params:{'*':string}}>('/assets/*',async(request,reply)=>{
      const asset=Object.hasOwn(manifest.assets,request.params['*'])?manifest.assets[request.params['*']]:null;
      if(!asset)return reply.code(404).send(errorEnvelope('NOT_FOUND',request.id));
      const compressed=encoding(request.headers['accept-encoding']);
      reply.type(asset.type).header('cache-control','public, max-age=31536000, immutable').header('vary','Accept-Encoding');
      if(compressed)reply.header('content-encoding',compressed);
      reply.header('content-length',compressed==='br'?asset.brSize:compressed==='gzip'?asset.gzipSize:asset.size);
      return reply.send(createReadStream(join(root,'assets',request.params['*']+(compressed==='br'?'.br':compressed==='gzip'?'.gz':''))));
    });
    const html=async(request:FastifyRequest,reply:FastifyReply)=>{const language=request.headers['accept-language']?.toLowerCase().startsWith('ru')?'ru':'en',catalog=await sites.get(),bar=siteSwitcher(catalog,sites.origin,language),navigation=taskNavigationMeta(catalog,taskNavigation);const nonce=randomBytes(24).toString('base64');return reply.type('text/html').header('content-security-policy',`default-src 'self'; script-src 'self'; style-src 'self' 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; font-src 'self'; img-src 'self' data:${spaceOrigin}; connect-src 'self'; frame-src 'self'${officeOrigin}; object-src 'none'; base-uri 'none'; form-action 'self'${officeOrigin}; frame-ancestors 'self'`).send(index.toString('utf8').replace('<body>','<body class="with-appbar">'+bar).replace('<head>','<head><meta name="yws-accent-sharing" content="'+encodeURIComponent(process.env.YWS_ACCENT_SHARING??'')+'">'+navigation+'<meta name="yourwiki-style-nonce" content="'+nonce+'">'));};
    web.get('/',html);web.get('/documents/:id',html);web.get('/account',html);web.get('/recent',html);web.get('/settings',html);web.get('/main',html);web.get('/dashboard',async(request,reply)=>reply.redirect('/main'+(request.url.includes('?')?request.url.slice(request.url.indexOf('?')):''),308));web.get('/folders/:id',html);
  });
}
