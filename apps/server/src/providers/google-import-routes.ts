import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Database} from '../database.ts';
import {providerRoutePolicy,providerGigaAuthorization,providerJobAuthorization,providerInputs} from './provider-route-policy.ts';
import {DocumentError} from '../document-errors.ts';
import {errorEnvelope} from '../errors.ts';
import type {GoogleImportRequests} from './google-import-jobs.ts';
export function registerGoogleImports(app:FastifyInstance,db:Database,service:GoogleImportRequests,publicUrl:string){
 function fail(error:unknown,request:FastifyRequest,reply:FastifyReply){if(!(error instanceof DocumentError))throw error;const status=({SESSION_REQUIRED:401,ACCESS_DENIED:403,CSRF_REJECTED:403,INVALID_REQUEST:400,NOT_FOUND:404,CONFLICT:409,PROVIDER_CONFIG_CHANGED:409,OPERATION_MISMATCH:409,SOURCE_ALREADY_BOUND:409,IMPORT_BUSY:409,PREVIEW_UNSUPPORTED:422,IMPORT_LIMIT:429,CONFIG_UNAVAILABLE:503} as Record<string,number>)[error.code]??500;return reply.code(status).send(errorEnvelope(status===500?'INTERNAL_ERROR':error.code,request.id));}
 const policy=providerRoutePolicy(db,publicUrl,fail,providerGigaAuthorization);
 const jobs=providerRoutePolicy(db,publicUrl,fail,providerJobAuthorization(db,'provider_google_imports'));
 app.get<{Params:{id:string}}>('/api/admin/google/imports/options/:id',{onRequest:policy.guard()},(request,reply)=>{try{const user=policy.actor(request);providerInputs(request,{queries:['revision','after'],empty:true});const q=request.query as Record<string,unknown>;if(typeof q.revision!=='string'||! /^[1-9][0-9]{0,15}$/.test(q.revision)||q.after!==undefined&&typeof q.after!=='string')throw new DocumentError('INVALID_REQUEST');return service.options(user.userId,request.params.id,Number(q.revision),q.after as string|undefined);}catch(error){return fail(error,request,reply);}});
 app.get('/api/admin/google/imports',{onRequest:policy.guard()},(request,reply)=>{try{const user=policy.actor(request);providerInputs(request,{queries:['connectionId','after'],empty:true});const q=request.query as Record<string,unknown>;if(typeof q.connectionId!=='string'||q.after!==undefined&&typeof q.after!=='string')throw new DocumentError('INVALID_REQUEST');return service.list(user.userId,q.connectionId,q.after as string|undefined);}catch(error){return fail(error,request,reply);}});
 app.post('/api/admin/google/imports',{onRequest:policy.guard(true),bodyLimit:2048},(request,reply)=>{try{const user=policy.actor(request,true);providerInputs(request,{json:true});const value=service.request(user.userId,request.body);return reply.code(['queued','receiving','staged'].includes(value.state)?202:200).send(value);}catch(error){return fail(error,request,reply);}});
 app.get<{Params:{id:string}}>('/api/admin/google/imports/:id',{onRequest:jobs.guard()},(request,reply)=>{try{const user=jobs.actor(request);providerInputs(request,{empty:true});return service.status(user.userId,request.params.id);}catch(error){return fail(error,request,reply);}});
}
