import {apiSessionHeartbeatCss,apiSessionHeartbeatScript} from './sdk-api-session-heartbeat.ts';
import {apiKeyColorMode,apiKeyPaletteCss} from './api-key-palette.ts';
import {submitApiKeyForm,apiKeyRevokeRedirect,apiSessionScriptPath,apiKeyThemePath,apiKeyThemeScript} from './sdk-api-key-management.ts';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {ApiKeyError} from '@yourworkspace/api-keys';
import {readTransaction,type Database} from './database.ts';
import {authenticateSession,csrfForToken,validCsrf} from './auth/sessions.ts';
import {sessionCookie} from './auth/routes.ts';
import {WikiApiKeys} from './auth/api-keys.ts';
import {apiKeyPagePaths,apiKeyCssPath,apiKeyStyles,renderApiKeyManagement} from './sdk-api-key-management.ts';
import {errorEnvelope} from './errors.ts';
import type {BlobStore} from './storage/blobs.ts';
import {DocumentService} from './documents.ts';

export function registerApiKeys(app:FastifyInstance,db:Database,publicUrl:string,storage?:BlobStore,loginAvailable=false,ownerStatus?: (id:string)=>Promise<boolean>){
 const keys=new WikiApiKeys(db),origin=new URL(publicUrl).origin,documents=storage?new DocumentService(db,storage):null;
 const authorize=(r:FastifyRequest,p:FastifyReply,redirect=false)=>{
  const actor=authenticateSession(db,sessionCookie(r));
  if(!actor){if(redirect&&loginAvailable)p.redirect('/api/auth/yourspace/start?return=%2FAPI',303);else p.code(401).send(errorEnvelope('SESSION_REQUIRED',r.id));return null;}
  if(actor.adminRole!=='giga'){p.code(403).send(errorEnvelope('ACCESS_DENIED',r.id));return null;}return actor;
 };
 const page=(r:FastifyRequest,p:FastifyReply,token?:string,error?:string)=>p.type('text/html; charset=utf-8').header('referrer-policy','same-origin').header('content-security-policy',"default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'").send(renderApiKeyManagement({product:'YourWiki',keys:keys.list(),csrfToken:csrfForToken(sessionCookie(r)),issuedToken:token,error,scopeDescription:'Только чтение метаданных документов: GET /api/external/v1/documents/{id}. Содержимое, изменение документов и управление сайтом недоступны. Ключ действует с правами выдавшего супер-администратора, пока учётная запись активна и сохраняет эту роль. Время истечения указано в UTC.'}));
 app.get(apiSessionScriptPath, async (_request,reply) => reply.type('text/javascript; charset=utf-8').send(apiSessionHeartbeatScript('/api/auth/yourspace/start', 'return')));
  app.get(apiKeyThemePath,async(_r,p)=>p.type('text/javascript; charset=utf-8').send(apiKeyThemeScript('YourWiki',apiKeyColorMode)));
 app.get(apiKeyCssPath,async(_r,p)=>p.type('text/css; charset=utf-8').send(apiKeyPaletteCss+'\n'+apiKeyStyles+'\n'+apiSessionHeartbeatCss));
 for(const path of apiKeyPagePaths)app.get(path,async(r,p)=>{if(!authorize(r,p,true))return;return page(r,p);});
 app.register(async forms=>{
  forms.addContentTypeParser('application/x-www-form-urlencoded',{parseAs:'string',bodyLimit:4096},(_r,body,done)=>{const params=new URLSearchParams(String(body));if([...params.keys()].some(key=>params.getAll(key).length!==1)){const error=Object.assign(new Error('Invalid form'),{code:'FST_ERR_VALIDATION'});return done(error);}done(null,Object.fromEntries(params));});
  for(const path of apiKeyPagePaths)forms.post(path,{bodyLimit:4096},async(r,p)=>{
   const actor=authorize(r,p);if(!actor)return;
   const body=r.body as Record<string,unknown>|null;
   if(r.headers.origin!==origin||typeof body?.csrfToken!=='string'||!validCsrf(actor,body.csrfToken))return p.code(403).send(errorEnvelope('CSRF_REJECTED',r.id));
   if(!body||Object.keys(body).some(k=>!['action','csrfToken','id','label','expiresAt'].includes(k)))return p.code(400).send(errorEnvelope('INVALID_REQUEST',r.id));
   try{
    const result=await submitApiKeyForm(body,{
      issue:(label,_expiry,ttl)=>keys.issue(actor.userId,label,ttl).token,
      revoke:id=>keys.revoke(actor.userId,id),
    });
    if(result.kind==='invalid')return page(r,p.code(400),undefined,result.message);
    if(result.kind==='revoked')return p.redirect(apiKeyRevokeRedirect.location,apiKeyRevokeRedirect.status);
    return page(r,p,result.token);
   }catch(error){if(error instanceof ApiKeyError&&error.code==='not_found')return p.code(404).send(errorEnvelope('NOT_FOUND',r.id));if(error instanceof TypeError||error instanceof ApiKeyError)return page(r,p.code(400),undefined,'Проверьте название и будущую дату истечения (UTC).');throw error;}
  });
 });
 app.get<{Params:{id:string}}>('/api/external/v1/documents/:id',async(r,p)=>{
  // Bearer keys authorize this one operation only. Cookies never substitute for a key.
  const header=r.headers.authorization,match=typeof header==='string'?/^Bearer ([^\s,]+)$/i.exec(header):null;
  if(ownerStatus){
   const initial=keys.verify(match?.[1]);
   if(!initial.active)return p.code(401).header('www-authenticate','Bearer').send(errorEnvelope('API_KEY_REQUIRED',r.id));
   let active:boolean;
   try{active=await ownerStatus(initial.key.ownerId);}
   catch{return p.code(503).send(errorEnvelope('IDENTITY_UNAVAILABLE',r.id));}
   if(!active)return p.code(401).header('www-authenticate','Bearer').send(errorEnvelope('API_KEY_REQUIRED',r.id));
  }
  return readTransaction(db,()=>{
   const result=keys.verify(match?.[1]);if(!result.active)return p.code(401).header('www-authenticate','Bearer').send(errorEnvelope('API_KEY_REQUIRED',r.id));
   if(!documents)return p.code(503).send(errorEnvelope('NOT_READY',r.id));
   if(!/^[a-zA-Z0-9_-]{1,128}$/.test(r.params.id))return p.code(404).send(errorEnvelope('NOT_FOUND',r.id));
   const document=documents.getAvailable(result.key.ownerId,r.params.id);
   if(!document)return p.code(404).send(errorEnvelope('NOT_FOUND',r.id));
   return {id:document.id,title:document.title,format:document.format,revision:document.revision};
  });
 });
}
