import {SyncActions} from './sync-actions.ts';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Database} from '../database.ts';
import type {BlobStore} from '../storage/blobs.ts';
import {providerRoutePolicy,providerDocumentAuthorization,providerInputs} from './provider-route-policy.ts';
import {errorEnvelope} from '../errors.ts';
import {DocumentError} from '../document-errors.ts';
import {ProviderSync} from './sync-status.ts';
export function registerProviderSync(app:FastifyInstance,db:Database,store:BlobStore,publicUrl:string){
 const service=new ProviderSync(db,store),actions=new SyncActions(db,store);
 const id={type:'string',minLength:1,maxLength:128},requestId={type:'string',pattern:'^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'};
 function fail(error:unknown,request:FastifyRequest,reply:FastifyReply){if(!(error instanceof DocumentError))throw error;const status=({SESSION_REQUIRED:401,CSRF_REJECTED:403,NOT_FOUND:404,ACCESS_DENIED:403,INVALID_REQUEST:400,CONFLICT:409,OPERATION_MISMATCH:409,SYNC_ACTION_PENDING:409,PROVIDER_CONFIG_CHANGED:409} as Record<string,number>)[error.code]??500;return reply.code(status).send(errorEnvelope(status===500?'INTERNAL_ERROR':error.code,request.id));}
 const policy=providerRoutePolicy(db,publicUrl,fail,providerDocumentAuthorization(db,store));
 app.get<{Params:{id:string}}>('/api/documents/:id/provider-sync/actions',{onRequest:policy.guard(),schema:{params:{type:'object',additionalProperties:false,required:['id'],properties:{id}}}},async (request,reply)=>{try{const user=(await policy.actor(request));providerInputs(request,{empty:true});return {action:(await actions.active(user.userId,request.params.id))};}catch(error){return fail(error,request,reply);}});
 app.get<{Params:{id:string;requestId:string}}>('/api/documents/:id/provider-sync/actions/:requestId',{onRequest:policy.guard(),schema:{params:{type:'object',additionalProperties:false,required:['id','requestId'],properties:{id,requestId}}}},async (request,reply)=>{try{const user=(await policy.actor(request));providerInputs(request,{empty:true});return (await actions.status(user.userId,request.params.id,request.params.requestId));}catch(error){return fail(error,request,reply);}});
 for(const kind of ['check','apply','discard'] as const)app.post<{Params:{id:string}}>(`/api/documents/:id/provider-sync/${kind}`,{onRequest:policy.guard(true),bodyLimit:2048,schema:{params:{type:'object',additionalProperties:false,required:['id'],properties:{id}}}},async (request,reply)=>{try{const user=(await policy.actor(request,true));providerInputs(request,{json:true});const value=(await actions.request(user,request.params.id,kind,request.body));return reply.code(value.state==='queued'?202:200).send(value);}catch(error){return fail(error,request,reply);}});

 app.get<{Params:{id:string}}>('/api/documents/:id/provider-sync',{onRequest:policy.guard(),schema:{params:{type:'object',additionalProperties:false,required:['id'],properties:{id:{type:'string',minLength:1,maxLength:128}}}}},async (request,reply)=>{
  try{const user=(await policy.actor(request));providerInputs(request,{empty:true});return (await service.status(user.userId,request.params.id));}catch(error){return fail(error,request,reply);}
 });
}
