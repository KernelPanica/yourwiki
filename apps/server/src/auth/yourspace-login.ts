import {hasSessionActivity} from '@yourworkspace/client/session-heartbeat';
import {externalSessionMaxHours,loginSessionLifetime} from './session-policy.ts';
import {repositorySql} from '../repository-sql.ts';
import {SqlSessionOutages} from '@yourworkspace/service/session-outage';
import {IdentityChecks,IdentityStatusUnavailable,identityCheckIsFresh} from '@yourworkspace/service/identity-freshness';
import {safeLoginReturn} from '@yourworkspace/client/return-path';
import {SqliteLoginStates} from './login-states.ts';
import type {LoginStates} from './login-state-contract.ts';
import {DatabaseBusyError,isDatabaseContention,withDatabaseRetry} from '../database-contention.ts';
import {provisionYourspaceUser,syncYourspaceGoogle} from './yourspace-provisioning.ts';
import {randomBytes,createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {transaction,type Database} from '../database.ts';
import type {SecretConfigs} from '../providers/secret-config.ts';
import {authenticateSession,authenticateSessionHash,createSession,revokeSession,sessionHeartbeatId,tokenHash,validCsrf} from './sessions.ts';
import {sessionCookie,sessionCookieHeader} from './routes.ts';
import {errorEnvelope} from '../errors.ts';
import {YourspaceOidc,YourspaceError,centralProfile,type YourspaceLoginOptions} from './yourspace-oidc.ts';
const cap=()=>randomBytes(32).toString('base64url'),hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const stateCookie='yourwiki_yourspace_state';
const localPath=(value:unknown)=>safeLoginReturn(value,path=>/^\/(?:$|API\/?$|api\/?$|account$|settings$|recent$|main$|dashboard$|(?:documents|folders)\/[^/]+$)/.test(path));
function loginFailure(code:string,next:unknown='/'){const params=new URLSearchParams({sso:code}),path=localPath(next);if(path!=='/')params.set('returnTo',path);return '/?'+params;}
function cookie(request:FastifyRequest,name:string){const all=(request.headers.cookie??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(name+'='));return all.length===1?all[0].slice(name.length+1):'';}
export async function registerYourspaceLogin(app:FastifyInstance,db:Database,secrets:SecretConfigs,origin:string,config:YourspaceLoginOptions,loginStates:LoginStates=new SqliteLoginStates(db)){
 const oidc=new YourspaceOidc(config),callback=origin+'/api/auth/yourspace/callback',secure=origin.startsWith('https:');
 const externalMax=oidc.external ? externalSessionMaxHours(process.env.YOURWIKI_SESSION_MAX_HOURS) : undefined;
 const stateHeader=(value:string,age:number)=>`${stateCookie}=${value}; Path=/api/auth/yourspace; HttpOnly; SameSite=Lax; Max-Age=${age}${secure?'; Secure':''}`;
 const inFlight=new Map<string,Promise<boolean|undefined>>();
 const ownerStatus=new IdentityChecks<boolean>(5_000);
 const outages=new SqlSessionOutages(db);
 // Old local/browser and legacy product sessions may otherwise keep Office capabilities alive after cutover.
 (await transaction(db,async ()=>{(await db.prepare('DELETE FROM sessions WHERE token_hash NOT IN (SELECT token_hash FROM yourspace_sessions WHERE issuer=?)').run(oidc.issuer));for(const table of ['sso_tokens','sso_codes','login_challenges','password_email_links','google_login_attempts','google_registration_attempts'])if((await db.prepare(repositorySql(db,"SELECT 1 FROM sqlite_master WHERE type='table' AND name=?","SELECT 1 FROM (SELECT tablename AS name,'table' AS type FROM pg_tables WHERE schemaname='public') AS sqlite_master WHERE type='table' AND name=?")).get(table)))(await db.prepare('DELETE FROM '+table).run());}));
 const blocked=(path:string,method:string)=>/^\/api\/auth\/(?:login|reset-password|accept-invitation|forgot-password|second-factor|google)(?:\/|$)/.test(path)||/^\/api\/account\/(?:password|contact-email|second-factor)(?:\/|$)/.test(path)||/^\/api\/sso(?:\/|$)/.test(path)||/^\/api\/admin\/users\/[^/]+\/password-reset$/.test(path)||path==='/api/admin/users'&&method==='POST'||path==='/api/admin/accounts/unlinked'||['/api/invitations','/api/admin/invitations'].includes(path)&&requestMethodIsWrite(method)||/^\/api\/people\/[^/]+$/.test(path)&&method==='PATCH';
 async function checkCentral(hash:string,row:{subject:string;encrypted_token:string},active=false){
  let task=inFlight.get(hash);if(!task){task=((async()=>{const startedAt=Date.now(),stored=secrets.decrypt(row.encrypted_token);if(typeof stored.token!=='string')throw new YourspaceError('invalid');let token:string=stored.token;
   if(typeof stored.refresh==='string'&&stored.refresh&&typeof stored.nonce==='string'&&typeof stored.expires==='number'&&stored.expires<Date.now()+120000){
    const fresh=await oidc.refresh(stored.refresh,stored.nonce,async refresh=>{(await db.prepare('UPDATE yourspace_sessions SET encrypted_token=? WHERE token_hash=?').run(secrets.encrypt({...stored,refresh}),hash));});if(fresh.subject!==row.subject||stored.mfa===true&&!fresh.mfa)throw new YourspaceError('invalid');
    token=fresh.accessToken;(await db.prepare('UPDATE yourspace_sessions SET encrypted_token=? WHERE token_hash=?').run(secrets.encrypt({token,refresh:fresh.refreshToken??stored.refresh,nonce:stored.nonce,expires:fresh.expiresAt,mfa:fresh.mfa}),hash));
   }
   const info=await oidc.userinfo(token,active);if(info.sub!==row.subject)throw new YourspaceError('invalid');if(!identityCheckIsFresh(startedAt))throw new DatabaseBusyError();await withDatabaseRetry(db,async ()=>(await transaction(db,async ()=>{const account=(await db.prepare('SELECT user_id FROM yourspace_identities WHERE issuer=? AND subject=?').get(oidc.issuer,row.subject)) as {user_id:string}|undefined;if(!account)throw new YourspaceError('invalid');if(!oidc.external)(await syncYourspaceGoogle(db,oidc.issuer,row.subject,account.user_id,centralProfile(info).google));(await db.prepare('UPDATE yourspace_sessions SET checked_at=? WHERE token_hash=?').run(startedAt,hash));})));if(oidc.external&&info.admin===false)ownerStatus.remember(row.subject,false,startedAt);return typeof info.admin==='boolean'?info.admin:undefined;})());inFlight.set(hash,task);}
  try{return await task;}finally{if(inFlight.get(hash)===task)inFlight.delete(hash);}
 }
 app.addHook('onRequest',async(request,reply)=>{
  reply.header('cache-control','no-store');
  const path=request.url.split('?')[0];
  if(path==='/api/auth/options')return reply.send({mode:oidc.external?'oidc':'yourspace',issuer:oidc.issuer,authorizationUrl:'/api/auth/yourspace/start',emailRecovery:false,googleLogin:false,sso:false});
  if(blocked(path,request.method))return reply.code(403).send(errorEnvelope('YOURSPACE_ONLY',request.id));
  if(path.startsWith('/api/auth/yourspace/')||path==='/api/auth/logout'||(!path.startsWith('/api/')&&!['/API','/API/','/api'].includes(path)))return;
  if(request.method==='GET'&&/^\/api\/external\/v1\/documents\/[A-Za-z0-9_-]{1,128}$/.test(path))return;
  if(request.method==='GET'&&/^\/api\/(?:internal\/)?integrations\/documents\/(?:resolve|[A-Za-z0-9_-]{1,128})$/.test(path))return;
  const token=sessionCookie(request);if(!token)return;const session=(await authenticateSession(db,token));
  const row=(await db.prepare('SELECT subject,encrypted_token,checked_at FROM yourspace_sessions WHERE token_hash=? AND issuer=?').get(tokenHash(token),oidc.issuer)) as {subject:string;encrypted_token:string;checked_at:number}|undefined;
  const hash=tokenHash(token),heartbeat=path==='/api/session/heartbeat';
  const expire=async ()=>{await outages.clear(hash);(await revokeSession(db,token));return reply.header('set-cookie',sessionCookieHeader(origin,'',0)).code(401).send(errorEnvelope('SESSION_REQUIRED',request.id));};
  const deadline=await outages.deadline(hash);
  if(!session||!row||deadline!==undefined&&deadline<=Date.now())return (await expire());
  if(!heartbeat&&deadline===undefined&&identityCheckIsFresh(row.checked_at))return;
  try{
   const admin=await checkCentral(session.tokenHash,row,heartbeat&&hasSessionActivity(request.headers)),current=(await authenticateSession(db,token)),currentDeadline=await outages.deadline(hash);
   if(!current||currentDeadline!==undefined&&currentDeadline<=Date.now()||oidc.external&&current.adminRole!=='member'&&admin===false)return (await expire());
   if(currentDeadline!==undefined)await outages.clear(hash);
  }catch(error){
   if(error instanceof DatabaseBusyError||isDatabaseContention(error))return reply.code(503).send(errorEnvelope('SERVER_BUSY',request.id));
   if(error instanceof YourspaceError&&error.kind==='unavailable'){
    const expiresAt=await outages.fail(hash,session.expiresAt);
    if(expiresAt<=Date.now())return (await expire());
    if(!heartbeat)return;
    return reply.code(503).send({...errorEnvelope('IDENTITY_UNAVAILABLE',request.id),state:'degraded',expiresAt,sessionId:sessionHeartbeatId(hash)});
   }
   if(error instanceof YourspaceError && (error.kind==='invalid'||error.kind==='unlinked'))return (await expire());
   request.log.error({errorType:error instanceof Error?error.name:'unknown'},'Session verification failed locally');
   return reply.code(503).send(errorEnvelope('SESSION_CHECK_UNAVAILABLE',request.id));
  }
 });
 app.get('/api/auth/yourspace/start',async(request,reply)=>{
  const query=request.query as Record<string,unknown>;
  try{const now=Date.now(),attempt='yourspace:'+hash(cookie(request,stateCookie)||cap());
   const state=cap(),browser=cap(),verifier=cap(),nonce=cap(),next=localPath(query.return);
   await loginStates.reserve({attempt,stateHash:hash(state),browserHash:hash(browser),encrypted:secrets.encrypt({verifier,nonce,next,mfa:query.mfa==='1'})},now);
   let metadata;
   try { metadata=await oidc.discovery(); }
   catch (error) {
    await loginStates.consume(hash(state),hash(browser),Date.now());
    throw error;
   }
   const target=new URL(metadata.authorization_endpoint);target.search=new URLSearchParams({client_id:oidc.clientId,response_type:'code',scope:oidc.external?'openid profile email':'openid profile email groups google_identity',redirect_uri:callback,state,nonce,code_challenge:hashChallenge(verifier),code_challenge_method:'S256',...(query.mfa==='1'?{acr_values:'mfa'}:{})}).toString();
   return reply.header('set-cookie',stateHeader(browser,600)).redirect(target.href,302);
  }catch{return reply.redirect(loginFailure('unavailable',query.return),303);}
 });
 app.get('/api/auth/yourspace/callback',async(request,reply)=>{
  reply.header('referrer-policy','no-referrer');
  let next='/',requestedMfa=false;
  try{const query=request.query as Record<string,unknown>,browser=cookie(request,stateCookie);if((query.iss!==undefined||!oidc.external)&&query.iss!==oidc.issuer||typeof query.state!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(query.state)||typeof query.code!=='string'||!(oidc.external?/^[^\x00-\x20\x7f]{1,4096}$/:/^[A-Za-z0-9_-]{43}$/).test(query.code)||!/^[A-Za-z0-9_-]{43}$/.test(browser))throw new YourspaceError('invalid');
   const context=secrets.decrypt(await loginStates.consume(hash(query.state),hash(browser),Date.now()));
   if(typeof context.verifier!=='string'||typeof context.nonce!=='string')throw new YourspaceError('invalid');
   next=localPath(context.next);requestedMfa=context.mfa===true;
   const identity=await oidc.exchange(query.code,context.verifier,context.nonce,callback);
   const session=(await transaction(db,async ()=>{const user=(await provisionYourspaceUser(db,oidc.issuer,identity.subject,identity.profile));if(user.admin_role!=='member'&&!identity.mfa)throw new YourspaceError('mfa_required');
    const externalHours=externalMax===undefined ? undefined : Math.min(externalMax,
      (await db.prepare('SELECT session_hours FROM app_state WHERE id=1').get() as {session_hours:number}).session_hours);
    const now=Date.now(),lifetime=loginSessionLifetime(identity,now,externalHours);
    if(lifetime<1000)throw new YourspaceError('invalid');
    const value=await createSession(db,user.id,now,lifetime,request.headers['user-agent']);
    (await db.prepare('INSERT INTO yourspace_sessions VALUES(?,?,?,?,?)').run(tokenHash(value.token),oidc.issuer,identity.subject,secrets.encrypt({token:identity.accessToken,refresh:identity.refreshToken??'',nonce:context.nonce,expires:identity.expiresAt,mfa:identity.mfa}),Date.now()));
    if((await db.prepare(repositorySql(db,"SELECT 1 FROM sqlite_master WHERE name='administration_audit'","SELECT 1 FROM (SELECT tablename AS name,'table' AS type FROM pg_tables WHERE schemaname='public') AS sqlite_master WHERE name='administration_audit'")).get()))(await db.prepare('INSERT INTO administration_audit(actor_id,action,target,created_at) VALUES(?,?,?,?)').run(user.id,'login.yourspace',user.id,Date.now()));
    if((await db.prepare(repositorySql(db,"SELECT 1 FROM sqlite_master WHERE name='security_log'","SELECT 1 FROM (SELECT tablename AS name,'table' AS type FROM pg_tables WHERE schemaname='public') AS sqlite_master WHERE name='security_log'")).get()))(await db.prepare('INSERT INTO security_log(created_at,action,actor_id,subject_id,details) VALUES(?,?,?,?,?)').run(Date.now(),'login.yourspace',user.id,user.id,'{}'));return value;
   }));
   (await revokeSession(db,sessionCookie(request)));return reply.header('set-cookie',[sessionCookieHeader(origin,session.token,session.maxAge),stateHeader('',0)]).redirect(localPath(context.next),303);
  }catch(error){const code=error instanceof YourspaceError?error.kind:'invalid';
   if(code==='mfa_required'&&!requestedMfa)return reply.header('set-cookie',stateHeader('',0)).redirect('/api/auth/yourspace/start?'+new URLSearchParams({return:next,mfa:'1'}),303);
   return reply.header('set-cookie',stateHeader('',0)).redirect(loginFailure(code,next),303);
  }
 });
 app.post('/api/auth/yourspace/logout',async(request,reply)=>{
  const token=sessionCookie(request),session=(await authenticateSession(db,token));
  if(session&&(request.headers.origin!==origin||typeof request.headers['x-csrf-token']!=='string'||!validCsrf(session,request.headers['x-csrf-token'])))return reply.code(403).send(errorEnvelope('CSRF_REJECTED',request.id));
  if(!session&&request.headers.origin!==origin)return reply.code(403).send(errorEnvelope('CSRF_REJECTED',request.id));
  (await revokeSession(db,token));return reply.header('set-cookie',sessionCookieHeader(origin,'',0)).send({logoutUrl:oidc.logoutUrl(origin+'/')});
 });
 return async (userId:string)=>{
  const binding=(await db.prepare('SELECT subject FROM yourspace_identities WHERE user_id=? AND issuer=?').get(userId,oidc.issuer)) as {subject:string}|undefined;
  if(!binding)return false;
  return (await ownerStatus.check(binding.subject,async()=>{
   if(!oidc.external){const status=await oidc.directoryStatus(binding.subject);return status.active&&status.role==='superadmin';}
   const identity=await oidc.externalStatus(binding.subject);
   if(identity)return identity.active&&identity.admin;
   const rows=(await db.prepare(`SELECT s.token_hash,s.subject,s.encrypted_token FROM yourspace_sessions s
     JOIN sessions l ON l.token_hash=s.token_hash WHERE l.user_id=? AND s.issuer=? AND s.subject=? AND l.expires_at>?
     ORDER BY s.checked_at DESC LIMIT 3`).all(userId,oidc.issuer,binding.subject,Date.now())) as {token_hash:string;subject:string;encrypted_token:string}[];
   for(const row of rows){
    if(!(await authenticateSessionHash(db,row.token_hash)))continue;
    try{const admin=await checkCentral(row.token_hash,row);if(admin!==undefined)return admin;}
    catch(error){if(!(error instanceof YourspaceError)||error.kind==='unavailable')throw error;}
   }
   throw new IdentityStatusUnavailable();
  }));
 };

}
const hashChallenge=(verifier:string)=>createHash('sha256').update(verifier).digest('base64url');

const requestMethodIsWrite=(method:string)=>!['GET','HEAD','OPTIONS'].includes(method);
