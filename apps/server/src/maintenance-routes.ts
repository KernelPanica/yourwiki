import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Database} from './database.ts';
import {authenticateSession,csrfForToken,validCsrf} from './auth/sessions.ts';
import {sessionCookie} from './auth/routes.ts';
import {errorEnvelope} from './errors.ts';
import {maintenanceHtml,maintenanceMessage} from '@yourworkspace/client/maintenance';
import {maintenanceState,setManualMaintenance,tryEnterWorkspace,withBackupPause} from './maintenance-state.ts';
import {bindMaintenanceWorkspace} from './maintenance-runtime.ts';

export function registerMaintenance(app:FastifyInstance,db:Database,workspace:string,publicUrl:string){
 bindMaintenanceWorkspace(db,workspace);
 const origin=new URL(publicUrl).origin,requests=new Map<FastifyRequest,FastifyReply>();let release:(()=>void|Promise<unknown>)|null=null;
 const admin=async (r:FastifyRequest)=>{const a=(await authenticateSession(db,sessionCookie(r)));return a?.adminRole==='giga'?a:null;};
 const control=(r:FastifyRequest)=>{
  const path=r.url.split('?')[0];
  return path==='/api/admin/maintenance'||path==='/api/admin/maintenance/form'||path==='/settings'||
   path==='/api/admin/backups'&&['GET','POST'].includes(r.method);
 };
 const unavailable=(r:FastifyRequest,p:FastifyReply)=>{
  p.code(503).header('retry-after','30').header('cache-control','no-store');
  if(r.url.startsWith('/api/')||r.url.startsWith('/assets/')||r.url.startsWith('/wopi/'))return p.send({...errorEnvelope('MAINTENANCE',r.id),message:maintenanceMessage});
  return p.type('text/html').header('content-security-policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'").send(maintenanceHtml);
 };
 app.addHook('onRequest',async(r,p)=>{
  const active=maintenanceState(workspace).active;
  if(control(r)&&(await admin(r))){
   if(active&&r.url.split('?')[0]==='/settings'&&['GET','HEAD'].includes(r.method)){
    const state=maintenanceState(workspace),csrf=csrfForToken(sessionCookie(r));
    const form='<section aria-label="Maintenance controls"><p>Manual maintenance: '+(state.manual?'enabled':'disabled')+'. Backup: '+(state.backup?'in progress':'idle')+'.</p><form method="post" action="/api/admin/maintenance/form"><input type="hidden" name="csrf" value="'+csrf+'"><button name="enabled" value="'+(state.manual?'false':'true')+'">'+(state.manual?'Disable':'Enable')+' manual maintenance</button></form><p>Backup maintenance ends automatically. Manual maintenance remains until you disable it.</p><a href="/settings">Refresh status</a></section>';
    return p.code(503).type('text/html').header('cache-control','no-store').header('retry-after','30').header('content-security-policy',"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'").send(maintenanceHtml.replace('</main>',form+'</main>'));
   }
   if(r.url.split('?')[0]!=='/settings')return;
  }
  if(active)return unavailable(r,p);
  if(!release){release=tryEnterWorkspace(workspace);if(!release)return unavailable(r,p);}
  requests.set(r,p);
  let done=false;const finish=async ()=>{if(done)return;done=true;requests.delete(r);if(!requests.size){(await release?.());release=null;}};
  r.raw.once('aborted',finish);p.raw.once('finish',finish);p.raw.once('close',finish);
 });
 // Event streams otherwise retain a shared lease forever; close them before draining.
 const timer=setInterval(()=>{if(!requests.size)return;try{if(!maintenanceState(workspace).active)return;}catch{/* Close streams if coordination cannot be verified. */}for(const [r,p] of requests)if(r.url.split('?')[0]==='/api/changes')p.raw.destroy();},100);timer.unref();
 app.addHook('preClose',async()=>{clearInterval(timer);});
 app.addHook('onClose',async()=>{(await release?.());release=null;});
 const authorize=async (r:FastifyRequest,p:FastifyReply,csrf?:string)=>{
  const a=(await authenticateSession(db,sessionCookie(r)));if(!a){p.code(401).send(errorEnvelope('SESSION_REQUIRED',r.id));return null;}
  if(a.adminRole!=='giga'){p.code(403).send(errorEnvelope('ACCESS_DENIED',r.id));return null;}
  if(csrf!==undefined&&(r.headers.origin!==origin||!validCsrf(a,csrf))){p.code(403).send(errorEnvelope('CSRF_REJECTED',r.id));return null;}
  return a;
 };
 const change=async(enabled:boolean)=>{setManualMaintenance(workspace,enabled);if(enabled)await withBackupPause(workspace,async()=>{});return maintenanceState(workspace);};
 app.get('/api/admin/maintenance',async(r,p)=>{if(!(await authorize(r,p)))return;return maintenanceState(workspace);});
 app.put('/api/admin/maintenance',{bodyLimit:1024},async(r,p)=>{
  if(!(await authorize(r,p,typeof r.headers['x-csrf-token']==='string'?r.headers['x-csrf-token']:'')))return;
  const v=r.body as {enabled?:unknown};if(r.headers['content-type']?.split(';')[0]!=='application/json'||!v||Object.keys(v).length!==1||typeof v.enabled!=='boolean')return p.code(400).send(errorEnvelope('INVALID_REQUEST',r.id));
  try{return await change(v.enabled);}catch{return p.code(409).send(errorEnvelope('MAINTENANCE_BUSY',r.id));}
 });
 app.register(async form=>{
  form.addContentTypeParser('application/x-www-form-urlencoded',{parseAs:'string',bodyLimit:1024},(_r,body,done)=>done(null,Object.fromEntries(new URLSearchParams(String(body)))));
  form.post('/api/admin/maintenance/form',{bodyLimit:1024},async(r,p)=>{
   const v=r.body as {csrf?:unknown;enabled?:unknown};if(!(await authorize(r,p,typeof v?.csrf==='string'?v.csrf:'')))return;
   if(!v||Object.keys(v).some(k=>!['csrf','enabled'].includes(k))||!['true','false'].includes(String(v.enabled)))return p.code(400).send(errorEnvelope('INVALID_REQUEST',r.id));
   try{await change(v.enabled==='true');return p.redirect('/settings',303);}catch{return p.code(409).send(errorEnvelope('MAINTENANCE_BUSY',r.id));}
  });
 });
}
