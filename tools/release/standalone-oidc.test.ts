import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildApp} from '../../apps/server/src/app.ts';
import {AccessService} from '../../apps/server/src/access.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {bootstrap} from '../../apps/server/src/release/workspace.ts';
import {linkIdentity} from '../../apps/server/src/release/identity.ts';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';
import {YourspaceOidc} from '../../apps/server/src/auth/yourspace-oidc.ts';
const issuer='https://id.test/realms/team',origin='https://wiki.test';
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
function jwt(claims:Record<string,unknown>){const data=[{alg:'RS256',kid:'k'},claims].map(x=>Buffer.from(JSON.stringify(x)).toString('base64url')).join('.');return data+'.'+sign('sha256',Buffer.from(data),privateKey).toString('base64url');}
test('standalone bootstrap, standard OIDC login and local ACL identity survive explicit linkage',async t=>{
 const root=await mkdtemp(join(tmpdir(),'wiki-standalone-'));t.after(async ()=>(await rm(root,{recursive:true,force:true})));
 await bootstrap(root,{publicUrl:origin,username:'admin',displayName:'Admin',issuer,subject:'admin-sub'});
 await assert.rejects(bootstrap(root,{publicUrl:origin,username:'other',displayName:'Other'}),/EXISTING_DATA/);
 const path=join(root,'workspace/database.sqlite3'),db=(await openDatabase(path)),admin=(await db.prepare("SELECT id,admin_role FROM users WHERE username='admin'").get()) as any;
 assert.equal(admin.admin_role,'giga');(await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('member','member','Member','!','member');INSERT INTO groups(id,name) VALUES('team','Team');INSERT INTO memberships VALUES('member','team')"));
 (await db.prepare('INSERT INTO resources(id,kind,owner_id,group_id,user_policies) VALUES(?,?,?,?,?)').run('private-folder','folder',admin.id,'team',JSON.stringify({member:{read:true,write:true}})));
 const access=new AccessService(db);assert.equal((await access.allows('member','private-folder','write')),true);
 (await linkIdentity(path,{issuer,subject:'member-sub',userId:'member'}));await assert.rejects(async ()=>(await linkIdentity(path,{issuer,subject:'admin-sub',userId:'member'})),/IDENTITY_CONFLICT/);
 assert.equal((await access.allows('member','private-folder','write')),true);
 assert.equal(((await db.prepare("SELECT group_id FROM memberships WHERE user_id='member'").get()) as any).group_id,'team');
 const codec=new FernetCodec(randomBytes(32).toString('base64url'));let nonce='',subject='admin-sub',tokenFailure=false;const calls:string[]=[];
 const fakeFetch=(async(input:any,init:any={})=>{const url=String(input);calls.push(url);
  if(url===issuer+'/.well-known/openid-configuration')return Response.json({issuer,authorization_endpoint:issuer+'/authorize',token_endpoint:issuer+'/token',userinfo_endpoint:issuer+'/userinfo',jwks_uri:'https://keys.test/oidc/jwks'});
  if(url==='https://keys.test/oidc/jwks')return Response.json({keys:[{...publicKey.export({format:'jwk'}),kid:'k',alg:'RS256'}]});
  if(url===issuer+'/token'){if(tokenFailure)return Response.json({error:'temporarily_unavailable'},{status:503});const now=Math.floor(Date.now()/1000);return Response.json({token_type:'Bearer',expires_in:3600,access_token:'opaque.token/not-space-format',refresh_token:'variable.refresh.token',id_token:jwt({iss:issuer,aud:'Wiki.Client',sub:subject,nonce,exp:now+3600,iat:now,amr:['pwd','mfa']})});}
  if(url===issuer+'/userinfo')return Response.json({sub:subject,preferred_username:'admin',name:'Admin',yourspace_google:{malformed:true}});
  throw Error('Unexpected request '+url);
 }) as typeof fetch;
 const app=(await buildApp({database:db,publicUrl:origin,contentSecrets:new SecretConfigs(codec),yourspaceLogin:{mode:'oidc',issuer,clientId:'Wiki.Client',clientSecret:'secret',fetch:fakeFetch}}));
 t.after(async()=>{await app.close();(await db.close());codec.close();});
 assert.equal((await app.inject('/api/auth/options')).json().mode,'oidc');
 const products=(await app.inject('/api/products')).json().products;assert.deepEqual(products.map((x:any)=>x.id),['yourwiki']);assert.equal(calls.length,0);
 await db.prepare('UPDATE app_state SET session_hours=2 WHERE id=1').run();
 const start=await app.inject('/api/auth/yourspace/start'),url=new URL(start.headers.location!);assert.equal(start.statusCode,302);assert.equal(url.searchParams.get('scope'),'openid profile email');nonce=url.searchParams.get('nonce')!;
 const result=await app.inject({url:'/api/auth/yourspace/callback?'+new URLSearchParams({state:url.searchParams.get('state')!,code:'arbitrary.code-from-provider'}),headers:{cookie:String(start.headers['set-cookie']).split(';')[0]}});assert.equal(result.headers.location,'/',result.body);
 const cookie=(result.headers['set-cookie'] as string[])[0].split(';')[0];const me=await app.inject({url:'/api/account',headers:{cookie}});assert.equal(me.statusCode,200,me.body);assert.equal(me.json().user.id,admin.id);assert.equal(me.json().yourspace,undefined);
 assert.match(String(result.headers['set-cookie']),/Max-Age=7200;/);
 assert.equal(((await db.prepare('SELECT count(*) n FROM users').get()) as any).n,2);
 // Return restoration uses the same standard OIDC entry/callback as the initial login.
 for(const next of ['/documents/shared-id?share=opaque%2Btoken&search=a%20b#heading-2','/folders/private-folder?sort=name#selected','/dashboard?tab=overview#summary','//outside.test','/api/auth/logout','/missing']){
  const started=await app.inject('/api/auth/yourspace/start?'+new URLSearchParams({return:next})),authorize=new URL(started.headers.location!);nonce=authorize.searchParams.get('nonce')!;
  const response=await app.inject({url:'/api/auth/yourspace/callback?'+new URLSearchParams({state:authorize.searchParams.get('state')!,code:'standard-provider-code'}),headers:{cookie:String(started.headers['set-cookie']).split(';')[0]}});
  assert.equal(response.statusCode,303,response.body);assert.equal(response.headers.location,next.startsWith('/documents/')||next.startsWith('/folders/')||next.startsWith('/dashboard?')?next:'/');
  assert.equal((await access.allows('member','private-folder','write')),true);
 }
 const destination='/documents/shared-id?share=opaque%2Btoken#heading-2';tokenFailure=true;
 const failed=await app.inject('/api/auth/yourspace/start?'+new URLSearchParams({return:destination})),authorize=new URL(failed.headers.location!);nonce=authorize.searchParams.get('nonce')!;
 const failure=await app.inject({url:'/api/auth/yourspace/callback?'+new URLSearchParams({state:authorize.searchParams.get('state')!,code:'standard-provider-code'}),headers:{cookie:String(failed.headers['set-cookie']).split(';')[0]}}),retry=new URL(failure.headers.location!,origin);
 assert.equal(retry.searchParams.get('returnTo'),destination);assert.equal(retry.searchParams.get('sso'),'unavailable');
 assert.ok(calls.every(x=>x.startsWith(issuer+'/')||x==='https://keys.test/oidc/jwks'));
});
test('external OIDC rejects unsupported issuer URLs and never accepts insecure remote issuers',()=>{
 for(const value of ['http://id.test/realm','https://id.test/realm?x=1','https://id.test/realm#fragment'])assert.throws(()=>new YourspaceOidc({mode:'oidc',issuer:value,clientId:'test',clientSecret:'secret'}));
});
