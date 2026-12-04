import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {openDatabase} from '../../apps/server/src/database.ts';
import {buildApp} from '../../apps/server/src/app.ts';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';
const source=process.env.YOURSPACE_SOURCE??'/home/kernelpanica/Projects/YourSpace';
const {service,Browser,origin:issuer}=await import(pathToFileURL(source+'/test/helpers.ts').href);
async function registeredWiki(t:TestContext,linked=false){
 const googleToken='synthetic-google-access-token-must-stay-in-space';
 const googleFetch=(async(url:string|URL,init?:RequestInit)=>{
  if(String(url)==='https://oauth2.googleapis.com/token')return Response.json({access_token:googleToken,token_type:'Bearer'});
  assert.equal(String(url),'https://openidconnect.googleapis.com/v1/userinfo');
  assert.equal(new Headers(init?.headers).get('authorization'),'Bearer '+googleToken);
  return Response.json({sub:'google-kim',email:'google-kim@example.test',email_verified:true});
 }) as typeof fetch;
 const {app:space}=await service(t,{google:{clientId:'google-test-client',clientSecret:'google-test-secret'},googleFetch}),origin='https://wiki.example.test',callback=origin+'/api/auth/yourspace/callback';
 const {secret}=space.ctx.oidc.addClient({id:'yourwiki',name:'YourWiki',redirectUris:[callback],postLogoutRedirectUris:[origin+'/']});
 if(linked)space.ctx.db.prepare('INSERT INTO google_links(user_id,subject,email,linked_at) VALUES(?,?,?,?)').run('kim','google-kim','google-kim@example.test',Date.now());
 const browser=new Browser(space);await browser.login('kim');
 const db=openDatabase(':memory:'),codec=new FernetCodec(randomBytes(32).toString('base64url'));
 const userinfoBodies:string[]=[];
 const fetchFromSpace=(async(url:any,init:RequestInit={})=>{const target=new URL(String(url));assert.equal(target.origin,issuer);const r=await space.inject({url:target.pathname+target.search,method:(init.method??'GET') as any,headers:init.headers as any,...(init.body?{payload:String(init.body)}:{})});assert.ok(!r.body.includes(googleToken),'Google access token stays inside YourSpace');if(target.pathname==='/oauth/userinfo')userinfoBodies.push(r.body);return new Response(r.body,{status:r.statusCode,headers:{'content-type':String(r.headers['content-type']??'application/json')}});}) as typeof fetch;
 const wiki=buildApp({database:db,publicUrl:origin,contentSecrets:new SecretConfigs(codec),yourspaceLogin:{issuer,clientId:'yourwiki',clientSecret:secret,fetch:fetchFromSpace}});
 t.after(async()=>{await wiki.close();db.close();codec.close();});
 const start=await wiki.inject('/api/auth/yourspace/start'),target=new URL(start.headers.location!);
 assert.ok(target.searchParams.get('scope')!.split(' ').includes('google_identity'));
 assert.equal(target.searchParams.get('code_challenge_method'),'S256');
 const central=await browser.get(target.pathname+target.search);
 assert.equal(central.statusCode,303,central.body);const back=new URL(central.headers.location!);
 const result=await wiki.inject({url:back.pathname+back.search,headers:{cookie:String(start.headers['set-cookie']).split(';')[0]}});assert.equal(result.headers.location,'/',result.body);
 const cookie=String(result.headers['set-cookie']).split(',').find(s=>s.trim().startsWith('yourwiki_v2_session='))!.trim().split(';')[0];
 const response=await wiki.inject({url:'/api/account',headers:{cookie}});assert.equal(response.statusCode,200,response.body);const account=response.json();assert.equal(account.user.username,'kim');assert.equal(account.user.adminRole,'member');assert.deepEqual(account.user.groups,[]);
 assert.equal((db.prepare('SELECT subject FROM yourspace_identities WHERE user_id=?').get(account.user.id) as any).subject,'kim');
 assert.equal((db.prepare('SELECT password_hash FROM users WHERE id=?').get(account.user.id) as any).password_hash,'!');
 return {space,browser,wiki,db,account,cookie,googleToken,userinfoBodies};
}

test('real YourSpace code + PKCE registers an unknown Wiki member and imports their actual linked Google identity',async t=>{
 const {db,account}=await registeredWiki(t,true);
 assert.equal((db.prepare('SELECT email FROM provider_google_identities WHERE user_id=?').get(account.user.id) as any).email,'google-kim@example.test');
});

test('Google linking and unlinking after Wiki registration sync on central session recheck without changing Wiki permissions',async t=>{
 const {space,browser,wiki,db,account,cookie,googleToken,userinfoBodies}=await registeredWiki(t);
 const userId=account.user.id;
 const identity=()=>db.prepare('SELECT subject,email,active,revision FROM provider_google_identities WHERE user_id=?').get(userId) as {subject:string;email:string;active:number;revision:number}|undefined;
 assert.equal(identity(),undefined,'registration works before Google is linked');
 assert.equal(JSON.parse(userinfoBodies.at(-1)!).yourspace_google,null);

 // Simulate permissions granted locally after registration. Central identity sync must preserve them.
 db.prepare("UPDATE users SET admin_role='simple' WHERE id=?").run(userId);
 db.prepare("INSERT INTO groups(id,name) VALUES('wiki-team','Wiki team')").run();
 db.prepare("INSERT INTO memberships(user_id,group_id) VALUES(?,'wiki-team')").run(userId);
 db.prepare("INSERT INTO resources(id,kind,owner_id,group_id,user_policies) VALUES('wiki-folder','folder',?,'wiki-team',?)").run(userId,JSON.stringify({[userId]:{read:true,write:false}}));
 const permissions=()=>({
  user:db.prepare('SELECT id,admin_role,active,auth_version FROM users WHERE id=?').get(userId),
  memberships:db.prepare('SELECT * FROM memberships WHERE user_id=? ORDER BY group_id').all(userId),
  resources:db.prepare('SELECT * FROM resources ORDER BY id').all(),
 });
 const before=permissions();
 const recheck=async()=>{
  db.prepare('UPDATE yourspace_sessions SET checked_at=? WHERE subject=?').run(Date.now()-61000,'kim');
  const response=await wiki.inject({url:'/api/account',headers:{cookie}});
  assert.equal(response.statusCode,200,response.body);
  assert.equal(response.json().user.id,userId);
  assert.equal(response.json().user.adminRole,'simple');
  assert.equal(response.json().user.groups.length,1);
  assert.ok(!response.body.includes(googleToken));
  assert.deepEqual(permissions(),before,'Google synchronization preserves local Wiki permissions');
  return response;
 };
 const googleStart=await browser.get('/google/start?purpose=link');
 const googleUrl=new URL(String(googleStart.headers.location));
 assert.equal(googleUrl.searchParams.get('scope'),'openid email','identity link never requests Drive scopes');
 const linked=await browser.get('/google/callback?'+new URLSearchParams({state:googleUrl.searchParams.get('state')!,code:'synthetic-google-code'}));
 assert.equal(linked.headers.location,'/account?google=linked',linked.body);
 assert.equal(identity(),undefined,'linking in YourSpace does not directly mutate Wiki');
 const callsBefore=userinfoBodies.length;
 await recheck();
 assert.equal(userinfoBodies.length,callsBefore+1,'stale session requests current OIDC userinfo');
 assert.deepEqual(identity(),{subject:'google-kim',email:'google-kim@example.test',active:1,revision:1});
 assert.equal((db.prepare('SELECT google_subject FROM yourspace_google_bindings WHERE user_id=?').get(userId) as any).google_subject,'google-kim');
 const fresh=await wiki.inject({url:'/api/account',headers:{cookie}});
 assert.equal(fresh.statusCode,200,fresh.body);
 assert.equal(userinfoBodies.length,callsBefore+1,'fresh session does not repeat central check');

 const unlinked=await browser.post('/account/google/unlink',{csrf:await browser.csrf()});
 assert.equal(unlinked.statusCode,200,unlinked.body);
 assert.equal(space.ctx.db.prepare('SELECT 1 FROM google_links WHERE user_id=?').get('kim'),undefined);
 assert.equal(identity()!.active,1,'managed identity remains until next central check');
 await recheck();
 assert.deepEqual(identity(),{subject:'google-kim',email:'google-kim@example.test',active:0,revision:2});
 assert.equal(db.prepare('SELECT 1 FROM yourspace_google_bindings WHERE user_id=?').get(userId),undefined);
 assert.equal(JSON.parse(userinfoBodies.at(-1)!).yourspace_google,null,'explicit unlink crosses the real OIDC transport');
 assert.equal((db.prepare('SELECT count(*) n FROM users').get() as any).n,1,'sync never creates another Wiki user');
 assert.equal((db.prepare('SELECT count(*) n FROM provider_connections').get() as any).n,0,'identity sync creates no Google storage credentials');
 for(const body of userinfoBodies){
  assert.ok(!body.includes(googleToken));
  assert.doesNotMatch(body, /"(?:access_token|refresh_token|id_token)"\s*:/,'Google credentials are not exposed in userinfo');
 }
 assert.ok(!db.serialize().includes(Buffer.from(googleToken)),'Google access token is not stored in Wiki');
});
