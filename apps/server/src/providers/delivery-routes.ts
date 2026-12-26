import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Database} from '../database.ts';
import type {BlobStore} from '../storage/blobs.ts';
import {SourceDelivery} from './delivery-status.ts';
import {DocumentError} from '../document-errors.ts';
import {providerRoutePolicy,providerDocumentAuthorization,providerInputs} from './provider-route-policy.ts';
import {errorEnvelope} from '../errors.ts';
export function registerProviderDelivery(app:FastifyInstance,db:Database,store:BlobStore,publicUrl:string){
 const service=new SourceDelivery(db,store);
 function fail(error:unknown,request:FastifyRequest,reply:FastifyReply){if(!(error instanceof DocumentError))throw error;const status=({SESSION_REQUIRED:401,CSRF_REJECTED:403,NOT_FOUND:404,ACCESS_DENIED:403,CONFLICT:409,INVALID_REQUEST:400} as Record<string,number>)[error.code]??500;return reply.code(status).send(errorEnvelope(status===500?'INTERNAL_ERROR':error.code,request.id));}
 const policy=providerRoutePolicy(db,publicUrl,fail,providerDocumentAuthorization(db,store));
 const params={type:'object',additionalProperties:false,required:['id'],properties:{id:{type:'string',minLength:1,maxLength:128}}};
 app.get<{Params:{id:string}}>('/api/documents/:id/provider-delivery',{onRequest:policy.guard(),schema:{params}},async (request,reply)=>{try{const user=(await policy.actor(request));providerInputs(request,{empty:true});return (await service.status(user.userId,request.params.id));}catch(error){return fail(error,request,reply);}});
 for(const action of ['retry','check'] as const)app.post<{Params:{id:string}}>(`/api/documents/:id/provider-delivery/${action}`,{onRequest:policy.guard(true),schema:{params},bodyLimit:4096},async (request,reply)=>{try{const user=(await policy.actor(request,true));providerInputs(request,{json:true});return (await service[action](user.userId,request.params.id,request.body));}catch(error){return fail(error,request,reply);}});
}
