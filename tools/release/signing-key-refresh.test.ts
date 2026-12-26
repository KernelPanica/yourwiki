import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildApp} from '../../apps/server/src/app.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';

const old=generateKeyPairSync('rsa',{modulusLength:2048}),rotated=generateKeyPairSync('rsa',{modulusLength:2048});
const key=(pair:typeof old,kid:string)=>({...pair.publicKey.export({format:'jwk'}),kid,alg:'RS256',use:'sig'});
const oldKey=key(old,'old-key'),rotatedKey=key(rotated,'rotated-key');
async function fixture(t:any,external=false){
 const directory=await mkdtemp(join(tmpdir(),'wiki-key-refresh-')),db=(await openDatabase(join(directory,'database.sqlite3'))),codec=new FernetCodec(randomBytes(32).toString('base64url')),secrets=new SecretConfigs(codec),origin='https://wiki.test',issuer=external?'https://identity.test/realm':'https://space.test',jwks=external?'https://keys.test/signing/jwks':issuer+'/oauth/jwks',clientId=external?'Wiki.Client':'yourwiki-local';
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('reader','reader','Reader','!','member'),('admin','admin','Admin','!','giga')"));
 (await db.prepare('INSERT INTO yourspace_identities VALUES(?,?,?)').run(issuer,'central-reader','reader'));
 let nonce='',kid='rotated-key',signer=rotated.privateKey,claims:Record<string,unknown>={},userinfoSubject='central-reader',responses:any[]=[{keys:[oldKey]},{keys:[rotatedKey]}],refreshToken='r'.repeat(43),refreshCalls=0,headerExtra:Record<string,unknown>={};
 const requests:{url:string;init:RequestInit}[]=[],jwksRequests:RequestInit[]=[];
 const fakeFetch=(async(url:any,init:RequestInit={})=>{
  const target=String(url);requests.push({url:target,init});assert.equal(init.redirect,'error');assert.ok(init.signal);
  if(target===issuer+'/.well-known/openid-configuration')return Response.json({issuer,authorization_endpoint:issuer+'/oauth/authorize',token_endpoint:issuer+'/oauth/token',userinfo_endpoint:issuer+'/oauth/userinfo',jwks_uri:jwks,end_session_endpoint:issuer+'/oauth/logout'});
  if(target===jwks){jwksRequests.push(init);return Response.json(responses[Math.min(jwksRequests.length-1,responses.length-1)]);}
  if(target===issuer+'/oauth/token'){
   const form=new URLSearchParams(String(init.body));if(form.get('grant_type')==='refresh_token'){refreshCalls++;assert.equal(form.get('refresh_token'),'r'.repeat(43));}
   const now=Math.floor(Date.now()/1000),data=[{alg:'RS256',kid,...headerExtra},{iss:issuer,aud:clientId,sub:'central-reader',nonce,iat:now,exp:now+600,amr:['pwd'],...claims}].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
   return Response.json({token_type:'Bearer',expires_in:600,access_token:'a'.repeat(43),refresh_token:refreshToken,id_token:data+'.'+sign('sha256',Buffer.from(data),signer).toString('base64url')});
  }
  if(target===issuer+'/oauth/userinfo')return Response.json({sub:userinfoSubject,name:'Reader',yourspace_status:'active'});
  throw Error('Unconfigured endpoint '+target);
 }) as typeof fetch;
 const app=(await buildApp({database:db,publicUrl:origin,contentSecrets:secrets,yourspaceLogin:{...(external?{mode:'oidc' as const}:{}),issuer,clientId,clientSecret:'synthetic-secret',fetch:fakeFetch}}));
 t.after(async()=>{await app.close();(await db.close());codec.close();await rm(directory,{recursive:true,force:true});});
 async function login(){const start=await app.inject('/api/auth/yourspace/start?return='+encodeURIComponent('/documents/shared?filter=a%20b#heading')),url=new URL(start.headers.location!);nonce=url.searchParams.get('nonce')!;return (await app.inject({url:'/api/auth/yourspace/callback?'+new URLSearchParams({iss:issuer,state:url.searchParams.get('state')!,code:external?'provider-code':'c'.repeat(43)}),headers:{cookie:String(start.headers['set-cookie']).split(';')[0]}}));}
 return {db,app,secrets,login,jwksRequests,requests,jwks,refreshCalls:()=>refreshCalls,set(options:{kid?:string;signer?:typeof signer;claims?:Record<string,unknown>;userinfoSubject?:string;responses?:any[];refreshToken?:string;header?:Record<string,unknown>}){kid=options.kid??kid;signer=options.signer??signer;claims=options.claims??claims;userinfoSubject=options.userinfoSubject??userinfoSubject;responses=options.responses??responses;refreshToken=options.refreshToken??refreshToken;headerExtra=options.header??headerExtra;}};
}

for(const external of [false,true]){
 const label=external?'external OIDC':'integrated YourSpace';
 test(label+': unknown rotated kid triggers one fresh configured JWKS request and authenticates',async t=>{
  const f=await fixture(t,external),response=await f.login();assert.equal(response.headers.location,'/documents/shared?filter=a%20b#heading',response.body);assert.equal(f.jwksRequests.length,2);
  assert.equal(f.jwksRequests[0]!.cache,undefined);assert.equal(f.jwksRequests[1]!.cache,'no-store');assert.equal((f.jwksRequests[1]!.headers as Record<string,string>)['cache-control'],'no-cache');
  assert.equal(((await f.db.prepare('SELECT count(*) n FROM sessions').get()) as {n:number}).n,1);assert.ok(f.requests.every(r=>r.url===f.jwks||r.url.startsWith(external?'https://identity.test/realm/':'https://space.test/')));
 });
 test(label+': persistent unknown and ambiguous kids cannot issue sessions',async t=>{
  for(const [responses,fetches] of [[[{keys:[oldKey]},{keys:[oldKey]}],2],[[{keys:[rotatedKey,rotatedKey]}],1],[[{keys:[oldKey]},{keys:[rotatedKey,rotatedKey]}],2]] as const){
   const f=await fixture(t,external);f.set({responses:[...responses]});const response=await f.login();assert.match(String(response.headers.location),/^\/\?sso=invalid/);assert.equal(f.jwksRequests.length,fetches);assert.equal(((await f.db.prepare('SELECT count(*) n FROM sessions').get()) as {n:number}).n,0);assert.equal(((await f.db.prepare('SELECT count(*) n FROM yourspace_sessions').get()) as {n:number}).n,0);
  }
 });
 test(label+': refreshed keys still require valid signatures, times, issuer, audience, nonce and userinfo binding',async t=>{
  const now=Math.floor(Date.now()/1000);
  for(const options of [{signer:old.privateKey},{claims:{nbf:now+600}},{claims:{nbf:'tomorrow'}},{claims:{exp:now-1}},{claims:{iat:now+600}},{claims:{iss:'https://outside.test'}},{claims:{aud:'other-client'}},{claims:{aud:[external?'Wiki.Client':'yourwiki-local','other-client']}},{claims:{azp:'other-client'}},{claims:{nonce:'wrong'}},{userinfoSubject:'other-subject'}]){
   const f=await fixture(t,external);f.set(options);const response=await f.login();assert.match(String(response.headers.location),/^\/\?sso=invalid/);assert.equal(f.jwksRequests.length,2);assert.equal(((await f.db.prepare('SELECT count(*) n FROM sessions').get()) as {n:number}).n,0);
  }
  const valid=await fixture(t,external);valid.set({claims:{nbf:now-1}});assert.equal((await valid.login()).headers.location,'/documents/shared?filter=a%20b#heading');
 });
 test(label+': a known key with a bad signature is rejected without retrying JWKS',async t=>{
  const f=await fixture(t,external);f.set({responses:[{keys:[rotatedKey]}],signer:old.privateKey});assert.match(String((await f.login()).headers.location),/^\/\?sso=invalid/);assert.equal(f.jwksRequests.length,1);assert.equal(((await f.db.prepare('SELECT count(*) n FROM sessions').get()) as {n:number}).n,0);
 });
 test(label+': malformed headers and oversized configured JWKS are rejected without extra refresh',async t=>{
  for(const [options,fetches] of [[{kid:''},0],[{header:{alg:'HS256'}},0],[{header:{jku:'https://outside.test/keys'}},0],[{responses:[{keys:Array(33).fill(oldKey)}]},1],[{responses:[{keys:[oldKey],padding:'x'.repeat(131072)}]},1]] as const){
   const f=await fixture(t,external);f.set(options as any);assert.match(String((await f.login()).headers.location),/^\/\?sso=invalid/);assert.equal(f.jwksRequests.length,fetches);assert.equal(((await f.db.prepare('SELECT count(*) n FROM sessions').get()) as {n:number}).n,0);
  }
 });
}

test('refresh-token rotation and browser session survive a signing-key rotation during central session renewal',async t=>{
 const f=await fixture(t);f.set({kid:'old-key',signer:old.privateKey,responses:[{keys:[oldKey]}]});const logged=await f.login(),cookie=(logged.headers['set-cookie'] as string[])[0]!.split(';')[0]!;
 const row=(await f.db.prepare('SELECT token_hash,encrypted_token FROM yourspace_sessions').get()) as {token_hash:string;encrypted_token:string},stored=f.secrets.decrypt(row.encrypted_token);stored.expires=1;(await f.db.prepare('UPDATE yourspace_sessions SET encrypted_token=?,checked_at=0 WHERE token_hash=?').run(f.secrets.encrypt(stored),row.token_hash));
 // The first renewal response is stale; the one forced request supplies the new key.
 f.jwksRequests.length=0;f.set({kid:'rotated-key',signer:rotated.privateKey,responses:[{keys:[oldKey]},{keys:[rotatedKey]}],refreshToken:'n'.repeat(43)});
 const response=await f.app.inject({url:'/api/account',headers:{cookie}});assert.equal(response.statusCode,200,response.body);assert.equal(f.refreshCalls(),1);assert.equal(f.jwksRequests.length,2);
 const renewed=(await f.db.prepare('SELECT token_hash,encrypted_token FROM yourspace_sessions').get()) as typeof row;assert.equal(renewed.token_hash,row.token_hash);assert.equal(f.secrets.decrypt(renewed.encrypted_token).refresh,'n'.repeat(43));assert.equal(((await f.db.prepare('SELECT count(*) n FROM sessions').get()) as {n:number}).n,1);
});
