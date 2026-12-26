import {externalSubjectStatus,oidcStatusUrl,yourSpaceSubjectStatus} from '@yourworkspace/service/identity-freshness';
import {withSigningKeyRefresh} from '@yourworkspace/service/signing-keys';
import {sessionActivityHeaders} from '@yourworkspace/client/session-heartbeat';
import {readSpaceSessionDeadline,spaceSessionClaim} from '@yourworkspace/service/session-deadline';
import {createPublicKey,verify} from 'node:crypto';
import type {webcrypto} from 'node:crypto';
export type YourspaceLoginOptions={issuer:string;clientId:string;clientSecret:string;mode?:'yourspace'|'oidc';fetch?:typeof fetch;integrationBearer?:boolean;integrationExternalBearer?:boolean;integrationOrigin?:string;statusUrl?:string};
export class YourspaceError extends Error{kind:'invalid'|'unavailable'|'unlinked'|'mfa_required'|'identity_conflict';constructor(kind:'invalid'|'unavailable'|'unlinked'|'mfa_required'|'identity_conflict'){super(kind);this.kind=kind;}}
export type GoogleIdentity={subject:string;email:string};
export type CentralProfile={username?:string;name?:string;google:GoogleIdentity|null|undefined};
/** The caller has validated the OIDC issuer, signature, nonce and userinfo subject. */
export function centralProfile(info:Record<string,unknown>):CentralProfile{
 let google:GoogleIdentity|null|undefined;
 if(Object.hasOwn(info,'yourspace_google')){
  if(info.yourspace_google===null)google=null;
  else{
   const value=info.yourspace_google as Record<string,unknown>;
   if(!value||typeof value!=='object'||Array.isArray(value)||value.email_verified!==true||typeof value.sub!=='string'||!/^[A-Za-z0-9_-]{1,255}$/.test(value.sub)||typeof value.email!=='string'||value.email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email))throw new YourspaceError('invalid');
   google={subject:value.sub,email:value.email.toLowerCase()};
  }
 }
 return {username:typeof info.preferred_username==='string'?info.preferred_username:undefined,name:typeof info.name==='string'?info.name:undefined,google};
}
const bad=():never=>{throw new YourspaceError('invalid');};
export function issuerOrigin(value:string){const u=new URL(value);if(u.username||u.password||u.hash||u.search||u.pathname!=='/'||u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))bad();return u.origin;}
export function oidcIssuer(value:string){const u=new URL(value);if(u.username||u.password||u.hash||u.search||u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))bad();return u.href.replace(/\/$/,'');}
export function integrationOrigin(value:string){
 const url=new URL(value);
 const privateHttp=url.protocol==='http:'&&(/^[a-z][a-z0-9-]*$/.test(url.hostname)||['127.0.0.1','[::1]'].includes(url.hostname));
 if(url.username||url.password||url.hash||url.search||url.pathname!=='/'||url.protocol!=='https:'&&!privateHttp)bad();
 return url.origin;
}
export class YourspaceOidc{
 readonly issuer:string;readonly clientId:string;readonly external:boolean;private secret:string;private fetch:typeof fetch;private readonly statusUrl?:string;
 private metadata:Record<string,string>|undefined;private until=0;private timeoutMs:number;private privateOrigin:string|undefined;
 constructor(options:YourspaceLoginOptions,timeoutMs=8000){if(!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>8000)bad();this.timeoutMs=timeoutMs;this.external=options.mode==='oidc';this.issuer=this.external?oidcIssuer(options.issuer):issuerOrigin(options.issuer);this.clientId=options.clientId;this.secret=options.clientSecret;this.fetch=options.fetch??fetch;this.statusUrl=oidcStatusUrl(options.statusUrl);this.privateOrigin=options.integrationOrigin?integrationOrigin(options.integrationOrigin):undefined;if(!(this.external?/^[^\x00-\x20\x7f]{1,255}$/:/^[a-z0-9-]{2,40}$/).test(this.clientId)||!this.secret||this.secret.length>512)bad();}
 async json(url:string,init:RequestInit={},trustedOrigin=new URL(this.external?url:this.issuer).origin){
  if(new URL(url).origin!==trustedOrigin)bad();const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),this.timeoutMs);
  try{const r=await this.fetch(url,{...init,redirect:'error',signal:controller.signal});if(r.status===400||r.status===401||r.status===403)bad();if(!r.ok||!r.body)throw new YourspaceError('unavailable');
   const reader=r.body.getReader(),chunks:Uint8Array[]=[];let size=0;try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>131072){await reader.cancel();bad();}chunks.push(value);}}finally{reader.releaseLock();}
   const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!value||typeof value!=='object'||Array.isArray(value))bad();return value as Record<string,any>;
  }catch(e){if(e instanceof YourspaceError)throw e;throw new YourspaceError('unavailable');}finally{clearTimeout(timer);controller.abort();}
 }
 async discovery(){
  if(this.metadata&&this.until>Date.now())return this.metadata;
  const m=await this.json(this.issuer+'/.well-known/openid-configuration');if(m.issuer!==this.issuer)bad();
  for(const key of ['authorization_endpoint','token_endpoint','userinfo_endpoint','jwks_uri','end_session_endpoint']){if(this.external&&key==='end_session_endpoint'&&m[key]===undefined)continue;if(typeof m[key]!=='string')bad();const url=new URL(m[key]);if((!this.external&&url.origin!==new URL(this.issuer).origin)||(this.external&&url.protocol!=='https:'&&!(url.protocol==='http:'&&new URL(this.issuer).protocol==='http:'&&url.origin===new URL(this.issuer).origin))||url.username||url.password||url.hash)bad();}
  this.metadata=m as Record<string,string>;this.until=Date.now()+300000;return this.metadata;
 }
 async exchange(code:string,verifier:string,nonce:string,redirectUri:string){
  const m=await this.discovery(),response=await this.json(m.token_endpoint,{method:'POST',headers:{authorization:'Basic '+Buffer.from(encodeURIComponent(this.clientId)+':'+encodeURIComponent(this.secret)).toString('base64'),'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirectUri}).toString()});
  return (await this.validate(response,nonce,true));
 }
 async refresh(refreshToken:string,nonce:string,onRotate?:(token:string)=>void|Promise<unknown>){
  const m=await this.discovery(),response=await this.json(m.token_endpoint,{method:'POST',headers:{authorization:'Basic '+Buffer.from(encodeURIComponent(this.clientId)+':'+encodeURIComponent(this.secret)).toString('base64'),'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:refreshToken}).toString()});if(!this.external&&!this.validToken(response.refresh_token))bad();if(response.refresh_token!==undefined){if(!this.validToken(response.refresh_token))bad();(await onRotate?.(response.refresh_token));}return (await this.validate(response,nonce));
 }
 private validToken(value:unknown):value is string{return typeof value==='string'&&(this.external?value.length>0&&value.length<=16384&&!/[\x00-\x20\x7f]/.test(value):/^[A-Za-z0-9_-]{43}$/.test(value));}
 private async validate(response:Record<string,any>,nonce:string,initial=false){
  const m=await this.discovery();
  if(typeof response.id_token!=='string'||response.id_token.length>32768||!/^Bearer$/i.test(response.token_type)||!this.validToken(response.access_token)||!Number.isSafeInteger(response.expires_in)||response.expires_in<1||response.expires_in>(this.external?86400:900))bad();
  const parts=response.id_token.split('.');if(parts.length!==3||parts.some((p:string)=>!p||!/^[A-Za-z0-9_-]+$/.test(p)))bad();
  let h:any,c:any;try{h=JSON.parse(Buffer.from(parts[0],'base64url').toString());c=JSON.parse(Buffer.from(parts[1],'base64url').toString());}catch{bad();}
  if(!h||h.alg!=='RS256'||typeof h.kid!=='string'||!h.kid||h.kid.length>128||h.crit||h.jku||h.x5u)bad();
  const signingKey=await withSigningKeyRefresh<webcrypto.JsonWebKey&{kid?:string}>(h.kid,async fresh=>{
   const keys=await this.json(m.jwks_uri,fresh?{cache:'no-store',headers:{'cache-control':'no-cache',pragma:'no-cache'}}:{});
   if(!Array.isArray(keys.keys)||keys.keys.length>32)bad();return keys.keys;
  },key=>!!key&&typeof key==='object'&&key.kid===h.kid&&key.kty==='RSA'&&(!key.alg||key.alg==='RS256')&&(!key.use||key.use==='sig'));
  if(!signingKey)bad();try{const key=createPublicKey({key:signingKey!,format:'jwk'});if((key.asymmetricKeyDetails?.modulusLength??0)<2048||!verify('sha256',Buffer.from(parts[0]+'.'+parts[1]),key,Buffer.from(parts[2],'base64url')))bad();}catch{bad();}
  const now=Math.floor(Date.now()/1000),aud=typeof c?.aud==='string'?[c.aud]:c?.aud;
  if(!c||c.iss!==this.issuer||!Array.isArray(aud)||!aud.includes(this.clientId)||aud.length>1&&c.azp!==this.clientId||c.azp!==undefined&&c.azp!==this.clientId||(initial||!this.external||c.nonce!==undefined)&&c.nonce!==nonce||typeof c.sub!=='string'||!c.sub||c.sub.length>(this.external?255:128)||/[\x00-\x20\x7f]/.test(c.sub)||!Number.isSafeInteger(c.exp)||c.exp<=now||c.exp>now+(this.external?86400:900)||!Number.isSafeInteger(c.iat)||c.iat>now+30||c.iat>c.exp||c.nbf!==undefined&&(!Number.isSafeInteger(c.nbf)||c.nbf>now))bad();
  // Only trust the session deadline from the verified YourSpace ID token, never from userinfo.
  let sessionExpiresAt:number|undefined;
  if(!this.external){
   try{sessionExpiresAt=readSpaceSessionDeadline(c[spaceSessionClaim]);}catch{bad();}
  }
  const info=await this.userinfo(response.access_token);if(info.sub!==c.sub)bad();
  if(response.refresh_token!==undefined&&!this.validToken(response.refresh_token))bad();
  return {sessionExpiresAt,authenticatedAt:typeof c.auth_time==='number'&&Number.isSafeInteger(c.auth_time*1000)?c.auth_time*1000:undefined,profile:this.external?{username:typeof info.preferred_username==='string'?info.preferred_username:undefined,name:typeof info.name==='string'?info.name:undefined,google:undefined}:centralProfile(info),refreshToken:response.refresh_token as string|undefined,subject:c.sub as string,mfa:Array.isArray(c.amr)&&c.amr.includes('mfa'),accessToken:response.access_token as string,expiresAt:Math.min(c.exp*1000,Date.now()+response.expires_in*1000)};
 }
 async externalStatus(subject:string){return this.statusUrl?(await externalSubjectStatus(this.fetch,this.statusUrl,this.clientId,this.secret,subject)):undefined;}
 async directoryStatus(subject:string){return (await yourSpaceSubjectStatus(this.fetch,this.privateOrigin??this.issuer,this.clientId,this.secret,subject));}
 async userinfo(token:string,active=false){const m=await this.discovery(),info=await this.json(m.userinfo_endpoint,{cache:'no-store',headers:{authorization:'Bearer '+token,'cache-control':'no-cache',...(active&&!this.external?sessionActivityHeaders:{})}});if(typeof info.sub!=='string'||!info.sub||info.active===false||info.yourspace_status==='left')bad();return info;}
 async introspect(token:string,operation?:string){
  let endpoint:string, targetOrigin:string;
  if(operation){
   if(!this.privateOrigin)return bad();
   targetOrigin=this.privateOrigin;
   endpoint=targetOrigin+'/oauth/external-token/introspect';
  }else if(this.privateOrigin){
   targetOrigin=this.privateOrigin;
   endpoint=targetOrigin+'/oauth/introspect';
  }else{
   const metadata=await this.discovery();
   if(metadata.introspection_endpoint!==this.issuer+'/oauth/introspect')return bad();
   targetOrigin=this.issuer;
   endpoint=metadata.introspection_endpoint;
  }
  const body=new URLSearchParams({token});
  if(operation)body.set('operation',operation);
  return (await this.json(endpoint,{method:'POST',headers:{
   authorization:'Basic '+Buffer.from(encodeURIComponent(this.clientId)+':'+encodeURIComponent(this.secret)).toString('base64'),
   'content-type':'application/x-www-form-urlencoded',
  },body:body.toString()},targetOrigin));
 }
 logoutUrl(returnUri:string){if(this.external)return returnUri;return this.issuer+'/oauth/logout?'+new URLSearchParams({client_id:this.clientId,post_logout_redirect_uri:returnUri}).toString();}
}
