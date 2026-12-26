import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Database} from '../database.ts';
import {providerRoutePolicy,providerGigaAuthorization,providerJobAuthorization,providerInputs} from './provider-route-policy.ts';
import {DocumentError} from '../document-errors.ts';
import {errorEnvelope} from '../errors.ts';
import type {GoogleDiscoveryRequests} from './google-discovery-jobs.ts';
export function registerGoogleDiscovery(app:FastifyInstance,db:Database,service:GoogleDiscoveryRequests,publicUrl:string){
 function fail(error:unknown,request:FastifyRequest,reply:FastifyReply){if(!(error instanceof DocumentError))throw error;const status=({SESSION_REQUIRED:401,ACCESS_DENIED:403,CSRF_REJECTED:403,INVALID_REQUEST:400,NOT_FOUND:404,OPERATION_MISMATCH:409,CONFLICT:409,PROVIDER_CONFIG_CHANGED:409,CONFIG_UNAVAILABLE:503,DISCOVERY_LIMIT:429} as Record<string,number>)[error.code]??500;if(status===429||status===503)reply.header('retry-after','5');return reply.code(status).send(errorEnvelope(status===500?'INTERNAL_ERROR':error.code,request.id));}
 const policy=providerRoutePolicy(db,publicUrl,fail,providerGigaAuthorization);
 const jobs=providerRoutePolicy(db,publicUrl,fail,providerJobAuthorization(db,'provider_google_discovery_jobs'));
 app.post('/api/admin/google/discovery',{onRequest:policy.guard(true),bodyLimit:2048},async (request,reply)=>{try{const user=(await policy.actor(request,true));providerInputs(request,{json:true});const result=(await service.request(user.userId,request.body));return reply.code(['queued','running'].includes(result.state)?202:200).send(result);}catch(error){return fail(error,request,reply);}});
 app.post<{Params:{id:string}}>('/api/admin/google/discovery/:id/cancel',{onRequest:jobs.guard(true),bodyLimit:2048},async (request,reply)=>{try{const user=(await jobs.actor(request,true));providerInputs(request,{json:true});if(!request.body||typeof request.body!=='object'||Array.isArray(request.body)||Object.keys(request.body).length)throw new DocumentError('INVALID_REQUEST');return (await service.cancel(user.userId,request.params.id));}catch(error){return fail(error,request,reply);}});
 app.get<{Params:{id:string}}>('/api/admin/google/discovery/:id/reconciliation',{onRequest:jobs.guard()},async (request,reply)=>{try{const user=(await jobs.actor(request));providerInputs(request,{empty:true});return (await service.reconciliation(user.userId,request.params.id));}catch(error){return fail(error,request,reply);}});
 app.get<{Params:{id:string}}>('/api/admin/google/discovery/:id',{onRequest:jobs.guard()},async (request,reply)=>{try{const user=(await jobs.actor(request));providerInputs(request,{empty:true});return (await service.status(user.userId,request.params.id));}catch(error){return fail(error,request,reply);}});
}
