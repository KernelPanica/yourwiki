import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Database} from '../database.ts';
import type {BlobStore} from '../storage/blobs.ts';
import type {SessionIdentity} from '../auth/sessions.ts';
import {SecretConfigs} from './secret-config.ts';
import {DocumentError} from '../document-errors.ts';
import {errorEnvelope} from '../errors.ts';
import {providerRoutePolicy,providerDocumentAuthorization,providerInputs} from './provider-route-policy.ts';
import {ProviderOperationTimeline} from './provider-operation-timeline.ts';
const limits={maxPageSize:100,retention:'no-automatic-expiry'} as const;
const decimal=(value:unknown):value is string=>typeof value==='string'&&/^(?:0|[1-9][0-9]{0,18})$/.test(value)&&BigInt(value)<=9223372036854775807n;
type Scope={purpose:'operation-seed'|'operation-cursor';documentId:string;userId:string;sessionHash:string;baseline:string;after:string;serverTime:number;since:number;expiresAt:number};
export type OperationTimelineSeed={seed:string;cursor:string;serverTime:number;expiresAt:number};
export type DocumentOperationTimeline={baseline:(documentId:string)=>Promise<string>;seed:(user:SessionIdentity,documentId:string,cursor:string)=>OperationTimelineSeed};
const status=(error:DocumentError)=>({SESSION_REQUIRED:401,CSRF_REJECTED:403,NOT_FOUND:404,ACCESS_DENIED:403,INVALID_REQUEST:400} as Record<string,number>)[error.code]??500;
export function registerProviderOperationTimeline(app:FastifyInstance,db:Database,store:BlobStore,secrets:SecretConfigs,publicUrl:string):DocumentOperationTimeline{
 const timeline=new ProviderOperationTimeline(db),documentAuthorization=providerDocumentAuthorization(db,store);
 const fail=(e:unknown,r:FastifyRequest,p:FastifyReply)=>{if(!(e instanceof DocumentError))throw e;const code=status(e);return p.code(code).send(errorEnvelope(code===500?'INTERNAL_ERROR':e.code,r.id));};
 // Opening a read-only timeline is observational, even though its bootstrap is CSRF-protected.
 const policy=providerRoutePolicy(db,publicUrl,fail,async (user,request)=>documentAuthorization(user,request,false));
 const encode=(scope:Scope)=>secrets.encrypt(scope);
 function decode(value:unknown,user:SessionIdentity,id:string,purpose:Scope['purpose']):Scope{
  if(typeof value!=='string'||value.length<1||value.length>4096||!/^[A-Za-z0-9_=-]+$/.test(value))throw new DocumentError('INVALID_REQUEST');
  let v:Record<string,unknown>;try{v=secrets.decrypt(value);}catch{throw new DocumentError('INVALID_REQUEST');}
  if(Object.keys(v).length!==9||v.purpose!==purpose||v.documentId!==id||v.userId!==user.userId||v.sessionHash!==user.tokenHash||!decimal(v.baseline)||!decimal(v.after)||BigInt(v.after)<BigInt(v.baseline)||!Number.isSafeInteger(v.serverTime)||Number(v.serverTime)<0||!Number.isSafeInteger(v.since)||Number(v.since)<Number(v.serverTime)||!Number.isSafeInteger(v.expiresAt)||Number(v.expiresAt)<=Number(v.serverTime))throw new DocumentError('INVALID_REQUEST');
  // Current session validity is authoritative, including a legitimately extended session.
  return {...v,expiresAt:user.expiresAt} as Scope;
 }
 const service:DocumentOperationTimeline={
  baseline:async id=>(await timeline.snapshot(id)).cursor,
  seed(user,id,cursor){const now=Date.now(),expiresAt=user.expiresAt;if(expiresAt<=now)throw new DocumentError('SESSION_REQUIRED');const scope:Scope={purpose:'operation-seed',documentId:id,userId:user.userId,sessionHash:user.tokenHash,baseline:cursor,after:cursor,serverTime:now,since:now,expiresAt};return {seed:encode(scope),cursor,serverTime:now,expiresAt};},
 };
 const params={type:'object',additionalProperties:false,required:['id'],properties:{id:{type:'string',minLength:1,maxLength:128}}};
 const beforeSend=async(r:FastifyRequest,p:FastifyReply,payload:unknown)=>{
  if(p.statusCode>=400)return payload;
  try{(await policy.actor(r));return payload;}catch(e){if(!(e instanceof DocumentError))throw e;const code=status(e);p.code(code).type('application/json');return JSON.stringify(errorEnvelope(code===500?'INTERNAL_ERROR':e.code,r.id));}
 };
 app.post<{Params:{id:string}}>('/api/documents/:id/operations/open',{onRequest:policy.guard(true),onSend:beforeSend,bodyLimit:8192,schema:{params}},async (r,p)=>{
  try{const user=(await policy.actor(r,true));providerInputs(r,{json:true});const v=r.body as {seed?:unknown;since?:unknown};if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==2||Object.keys(v).some(k=>!['seed','since'].includes(k))||!Number.isSafeInteger(v.since))throw new DocumentError('INVALID_REQUEST');
   const scope=decode(v.seed,user,r.params.id,'operation-seed'),since=Number(v.since);if(since<scope.serverTime||since>=user.expiresAt)throw new DocumentError('INVALID_REQUEST');
   return {cursor:encode({...scope,purpose:'operation-cursor',since}),serverTime:Date.now(),expiresAt:scope.expiresAt,limits};
  }catch(e){return fail(e,r,p);}
 });
 app.get<{Params:{id:string};Querystring:{cursor?:unknown;limit?:unknown}}>('/api/documents/:id/operations/events',{onRequest:policy.guard(),onSend:beforeSend,schema:{params}},async (r,p)=>{
  try{const user=(await policy.actor(r));providerInputs(r,{empty:true,queries:['cursor','limit']});const value=r.query.limit,limit=value===undefined?100:typeof value==='string'&&/^[1-9][0-9]{0,2}$/.test(value)?Number(value):0;if(limit<1||limit>100)throw new DocumentError('INVALID_REQUEST');
   const scope=decode(r.query.cursor,user,r.params.id,'operation-cursor'),page=(await timeline.page(r.params.id,scope.after,limit,scope.since));(await policy.actor(r));
   return {...page,nextCursor:encode({...scope,after:page.nextCursor}),expiresAt:scope.expiresAt,limits};
  }catch(e){return fail(e,r,p);}
 });
 return service;
}
