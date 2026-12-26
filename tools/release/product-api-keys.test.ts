import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,randomBytes,generateKeyPairSync,sign} from 'node:crypto';
import {buildApp} from '../../apps/server/src/app.ts';
import {openDatabase,type Database} from '../../apps/server/src/database.ts';
import {createSession,tokenHash} from '../../apps/server/src/auth/sessions.ts';
import {WikiApiKeys} from '../../apps/server/src/auth/api-keys.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';
import {PostgresDatabase} from '../../apps/server/src/postgres/runtime.ts';
import {initializePostgresProductSchema} from '../../apps/server/src/postgres/product-schema.ts';
const origin='https://wiki.example.test',pgUrl=process.env.YOURWIKI_API_KEYS_POSTGRES_URL;
async function fixture(t:TestContext,postgres=false,external=false,providerFetch?:typeof fetch){
 const root=await mkdtemp(join(tmpdir(),'wiki-local-api-')),path=join(root,'database.sqlite3');let db:Database,pgAdmin:PostgresDatabase|undefined,name:string|undefined,url:string|undefined;
 if(postgres){pgAdmin=new PostgresDatabase(pgUrl!);name='wiki_async_api_'+randomUUID().replaceAll('-','');(await pgAdmin.exec(`CREATE DATABASE ${name}`));const target=new URL(pgUrl!);target.pathname='/'+name;url=target.href;const pg=new PostgresDatabase(url);(await initializePostgresProductSchema(pg));db=pg as unknown as Database;}else db=(await openDatabase(path));
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga'),('other','other','Other','!','giga'),('simple','simple','Simple','!','simple'),('member','member','Member','!','member');INSERT INTO groups(id,name) VALUES('g','Group');INSERT INTO resources(id,kind,owner_id,group_id) VALUES('doc','document','admin','g');"));
 (await db.prepare("INSERT INTO documents(id,title,format,local_revision,created_at) VALUES('doc','Private title','txt',1,?)").run(Date.now()));
 (await db.prepare("INSERT INTO document_versions(document_id,revision,digest,size,author_id,created_at) VALUES('doc',1,?,3,'admin',?)").run('a'.repeat(64),Date.now()));
 const storage=await BlobStore.open(join(root,'store')),codec=new FernetCodec(randomBytes(32).toString('base64url')),secrets=new SecretConfigs(codec),admin=(await createSession(db,'admin')),other=(await createSession(db,'other')),simple=(await createSession(db,'simple')),member=(await createSession(db,'member'));
 if(external){(await db.prepare('INSERT INTO yourspace_identities VALUES(?,?,?)').run('https://identity.example.test','synthetic-admin','admin'));(await db.prepare('INSERT INTO yourspace_sessions VALUES(?,?,?,?,?)').run(tokenHash(admin.token),'https://identity.example.test','synthetic-admin',secrets.encrypt({token:'synthetic-access'}),Date.now()));}
 const app=(await buildApp({database:db,storage,publicUrl:origin,siteProducts:{fetch:async()=>new Response('{}',{status:503})},...(external?{contentSecrets:secrets,yourspaceLogin:{mode:'oidc' as const,issuer:'https://identity.example.test',clientId:'wiki',clientSecret:'synthetic-secret',...(providerFetch?{fetch:providerFetch}:{})}}:{})}));
 t.after(async()=>{await app.close();(await db.close());codec.close();if(pgAdmin){(await pgAdmin.exec(`DROP DATABASE ${name}`));(await pgAdmin.close());}await rm(root,{recursive:true,force:true});});
 const headers={origin,cookie:'yourwiki_v2_session='+admin.token,'content-type':'application/x-www-form-urlencoded'},api='/api/external/v1/documents/doc';
 const post=async (body:Record<string,string>,custom={})=>(await app.inject({method:'POST',url:'/API',headers:{...headers,...custom},payload:new URLSearchParams({csrfToken:admin.csrf,...body}).toString()}));
 const issue=async(label='Integration')=>{const response=await post({action:'issue',label,'grant.wiki:documents:metadata':'1',expiresAt:new Date(Date.now()+3600_000).toISOString()});assert.equal(response.statusCode,200,response.body);const token=/value="(ywiki_[A-Za-z0-9_-]{43})"/.exec(response.body)?.[1];assert(token,response.body);return token;};
 return {db,app,post,issue,headers,admin,other,simple,member,api,path,url};
}
for(const postgres of [false,true]){
 const label=postgres?'PostgreSQL':'SQLite',options={skip:postgres&&!pgUrl};
 test(`${label}: local admin UI issues once, persists hash only, authenticates the scoped product read and revokes`,options,async t=>{
  const f=await fixture(t,postgres);
  for(const path of ['/API','/api','/API/','/api/']){const res=await f.app.inject({url:path,headers:f.headers});assert.equal(res.statusCode,200,res.body);assert.match(res.body,/YourWiki/);assert.doesNotMatch(res.body,/external-tokens/);assert.equal(res.headers['cache-control'],'no-store');}
  const css=await f.app.inject({url:'/api/assets/sdk-api-keys.css'});assert.equal(css.statusCode,200);assert.match(css.headers['content-type']!,/text\/css/);
  const token=await f.issue('<key & label>');const row=(await f.db.prepare('SELECT * FROM product_api_keys').get()) as any;assert.equal(row.label,'<key & label>');assert.match(row.token_hash,/^[a-f0-9]{64}$/);assert(!JSON.stringify(row).includes(token));
  const list=await f.app.inject({url:'/API',headers:f.headers});assert(!list.body.includes(token));assert.match(list.body,/&lt;key &amp; label&gt;/);
  const header={authorization:'Bearer '+token};const read=await f.app.inject({url:f.api,headers:header});assert.equal(read.statusCode,200,read.body);assert.deepEqual(read.json(),{id:'doc',title:'Private title',format:'txt',revision:1});
  assert.equal((await f.app.inject({url:'/api/documents/doc',headers:header})).statusCode,401);
  assert.equal((await f.app.inject({url:'/API',headers:header})).statusCode,401);
  assert.equal((await f.app.inject({method:'PATCH',url:'/api/documents/doc',headers:header,payload:{title:'changed'}})).statusCode,401);
  assert.equal((await f.app.inject({url:f.api,headers:f.headers})).statusCode,401);
  assert.equal((await f.app.inject({url:f.api+'?api_key='+token})).statusCode,401);
  assert.equal((await f.app.inject({url:'/api/external/v1/documents/unknown',headers:header})).statusCode,404);
  (await f.db.prepare('UPDATE resources SET trashed=1 WHERE id=?').run('doc'));assert.equal((await f.app.inject({url:f.api,headers:header})).statusCode,404);(await f.db.prepare('UPDATE resources SET trashed=0 WHERE id=?').run('doc'));
  assert.equal((await f.post({action:'revoke',id:row.id},{cookie:'yourwiki_v2_session='+f.other.token},)).statusCode,403);
  assert.equal((await f.app.inject({method:'POST',url:'/API',headers:{...f.headers,cookie:'yourwiki_v2_session='+f.other.token},payload:new URLSearchParams({action:'revoke',id:row.id,csrfToken:f.other.csrf}).toString()})).statusCode,303);
  assert.equal((await f.app.inject({url:f.api,headers:header})).statusCode,401);
  const reopened=postgres?new PostgresDatabase(f.url!):(await openDatabase(f.path));try{const keys=new WikiApiKeys(reopened as unknown as Database);assert.equal((await keys.list())[0]?.revoked,true);assert.equal((await keys.verify(token)).active,false);}finally{(await reopened.close());}
 });
 test(`${label}: selectable scopes, owned edits and unbounded expiry apply to the existing token`,options,async t=>{
  const f=await fixture(t,postgres),metadata='wiki:documents:metadata',resolve='wiki:documents:resolve';
  assert.equal((await f.post({action:'issue',label:'No scopes',expiresAt:''})).statusCode,400);
  assert.equal((await f.post({action:'issue',label:'Unknown',expiresAt:'','grant.wiki:write':'1'})).statusCode,400);
  const issued=await f.post({action:'issue',label:'Resolver',expiresAt:'',['grant.'+resolve]:'1'});
  assert.equal(issued.statusCode,200,issued.body);
  const token=/value="(ywiki_[A-Za-z0-9_-]{43})"/.exec(issued.body)![1],headers={authorization:'Bearer '+token};
  const row=await f.db.prepare('SELECT * FROM product_api_keys').get() as any;
  assert.equal(row.expires_at,8640000000000000);
  const own=await f.app.inject({url:'/API',headers:f.headers});assert.match(own.body,/name="action" value="update"/);
  assert.equal((await f.post({action:'update',id:row.id,label:'Bad CSRF',expiresAt:'',['grant.'+metadata]:'1',csrfToken:'bad'})).statusCode,403);
  assert.equal((await f.app.inject({url:f.api,headers})).statusCode,401);
  assert.equal((await f.app.inject({url:'/api/integrations/documents/doc',headers})).statusCode,401);
  const resolved=await f.app.inject({url:'/api/integrations/documents/resolve?url='+encodeURIComponent(origin+'/documents/doc'),headers});
  assert.equal(resolved.statusCode,200,resolved.body);assert.equal(resolved.json().id,'doc');
  assert.equal((await f.app.inject({url:'/api/internal/integrations/documents/doc',headers})).statusCode,401);
  const otherEdit=await f.app.inject({method:'POST',url:'/API',headers:{...f.headers,cookie:'yourwiki_v2_session='+f.other.token},payload:new URLSearchParams({action:'update',csrfToken:f.other.csrf,id:row.id,label:'Stolen',expiresAt:'',['grant.'+metadata]:'1'}).toString()});
  assert.equal(otherEdit.statusCode,404);
  assert.equal((await f.post({action:'update',id:row.id,label:'No permissions',expiresAt:''})).statusCode,400);
  const edit=await f.post({action:'update',id:row.id,label:'Metadata only',expiresAt:'2099-01-01T00:00',['grant.'+metadata]:'1'});assert.equal(edit.statusCode,303,edit.body);
  assert.equal((await f.app.inject({url:f.api,headers})).statusCode,200);
  assert.equal((await f.app.inject({url:'/api/integrations/documents/doc',headers})).statusCode,200);
  assert.equal((await f.app.inject({url:'/api/integrations/documents/resolve?url='+encodeURIComponent(origin+'/documents/doc'),headers})).statusCode,401);
  const changed=await f.db.prepare('SELECT * FROM product_api_keys').get() as any;assert.equal(changed.token_hash,row.token_hash);assert.equal(changed.label,'Metadata only');assert(changed.expires_at<row.expires_at);
  await f.post({action:'revoke',id:row.id});
  assert.equal((await f.post({action:'update',id:row.id,label:'Revived',expiresAt:'',['grant.'+metadata]:'1'})).statusCode,404);
  assert.equal((await f.app.inject({url:'/api/integrations/documents/doc',headers})).statusCode,401);
 });
 test(`${label}: session roles, CSRF, explicit expiry, scope and owner lifecycle fail closed`,options,async t=>{
  const f=await fixture(t,postgres);
  assert.equal((await f.app.inject({url:'/API'})).statusCode,401);
  for(const actor of [f.simple,f.member]){const headers={...f.headers,cookie:'yourwiki_v2_session='+actor.token};assert.equal((await f.app.inject({url:'/API',headers})).statusCode,403);assert.equal((await f.post({action:'issue',label:'x',expiresAt:'2099-01-01T00:00'},headers)).statusCode,403);}
  assert.equal((await f.post({action:'issue',label:'x',expiresAt:'2099-01-01T00:00'},{origin:'https://evil.test'})).statusCode,403);
  assert.equal((await f.post({action:'issue',label:'x',expiresAt:'2099-01-01T00:00',csrfToken:'bad'})).statusCode,403);
  for(const expiresAt of [ '2024-02-31T12:00', '2020-01-01T00:00','garbage'])assert.equal((await f.post({action:'issue',label:'x',expiresAt})).statusCode,400);
  assert.equal((await f.post({action:'issue',label:' '.repeat(2),expiresAt:'2099-01-01T00:00'})).statusCode,400);
  const token=await f.issue(),header={authorization:'Bearer '+token},row=(await f.db.prepare('SELECT id,created_at,expires_at FROM product_api_keys').get()) as any;
  (await f.db.prepare('UPDATE product_api_keys SET operations=? WHERE id=?').run('[\"wiki:write\"]',row.id));assert.equal((await f.app.inject({url:f.api,headers:header})).statusCode,401);(await f.db.prepare('UPDATE product_api_keys SET operations=? WHERE id=?').run('[\"wiki:documents:metadata\"]',row.id));
  (await f.db.prepare('UPDATE product_api_keys SET created_at=?,expires_at=? WHERE id=?').run(Date.now()-3600000,Date.now()-1000,row.id));assert.equal((await f.app.inject({url:f.api,headers:header})).statusCode,401);(await f.db.prepare('UPDATE product_api_keys SET created_at=?,expires_at=? WHERE id=?').run(row.created_at,row.expires_at,row.id));
  (await f.db.prepare('UPDATE users SET active=0 WHERE id=?').run('admin'));assert.equal((await f.app.inject({url:f.api,headers:header})).statusCode,401);(await f.db.prepare('UPDATE users SET active=1 WHERE id=?').run('admin'));
  (await f.db.prepare("UPDATE users SET admin_role='member' WHERE id='admin'").run());assert.equal((await f.app.inject({url:f.api,headers:header})).statusCode,401);(await f.db.prepare("UPDATE users SET admin_role='giga' WHERE id='admin'").run());
  (await Object.assign(f.admin,(await createSession(f.db,'admin'))));f.headers.cookie='yourwiki_v2_session='+f.admin.token;
  const second=await f.issue();(await f.db.prepare('UPDATE users SET auth_version=auth_version+1 WHERE id=?').run('admin'));assert.equal((await f.app.inject({url:f.api,headers:{authorization:'Bearer '+second}})).statusCode,401);
  assert.equal((await new WikiApiKeys(f.db,()=>row.expires_at+1).verify(token)).active,false);
  assert.equal((await new WikiApiKeys(f.db).verify(token.replace('ywiki_','yse_'))).active,false);
  (await f.db.prepare('UPDATE product_api_keys SET operations=? WHERE id=?').run('["wiki:write"]',row.id));assert.equal((await new WikiApiKeys(f.db).verify(token)).active,false);
 });
}
test('external OIDC installation uses local authenticated superadmin session and local key page',async t=>{
 const f=await fixture(t,false,true);const anon=await f.app.inject({url:'/API'});assert.equal(anon.statusCode,303);assert.equal(anon.headers.location,'/api/auth/yourspace/start?return=%2FAPI');
 // This is the same local session established by the tested OIDC callback; no live issuer is contacted.
 const page=await f.app.inject({url:'/API',headers:f.headers});assert.equal(page.statusCode,200,page.body);assert(!page.headers.location);await f.issue('External administrator');
 (await f.db.prepare('DELETE FROM yourspace_sessions WHERE token_hash=?').run(tokenHash(f.admin.token)));const lost=await f.app.inject({url:'/API',headers:f.headers});assert.equal(lost.statusCode,401);assert(!lost.body.includes('External administrator'));
});

test('external OIDC signed callback returns to API and can issue/read with a local Wiki key',async t=>{
 const issuer='https://identity.example.test',pair=generateKeyPairSync('rsa',{modulusLength:2048});let nonce='',admin=true,unavailable=false;
 const providerFetch=(async(input:any)=>{const url=String(input);
  if(url===issuer+'/.well-known/openid-configuration')return Response.json({issuer,authorization_endpoint:issuer+'/authorize',token_endpoint:issuer+'/token',userinfo_endpoint:issuer+'/userinfo',jwks_uri:issuer+'/jwks'});
  if(url===issuer+'/jwks')return Response.json({keys:[{...pair.publicKey.export({format:'jwk'}),kid:'api-test',alg:'RS256',use:'sig'}]});
  if(url===issuer+'/token'){const now=Math.floor(Date.now()/1000),body=[{alg:'RS256',kid:'api-test'},{iss:issuer,aud:'wiki',sub:'synthetic-admin',nonce,iat:now,exp:now+600,amr:['pwd','mfa']}].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');return Response.json({token_type:'Bearer',expires_in:600,access_token:'synthetic-access',id_token:body+'.'+sign('sha256',Buffer.from(body),pair.privateKey).toString('base64url')});}
  if(url===issuer+'/userinfo')return unavailable?new Response('',{status:503}):Response.json({sub:'synthetic-admin',name:'Admin',admin});
  throw new Error('Unexpected synthetic issuer request');
 }) as typeof fetch;
 const f=await fixture(t,false,true,providerFetch),start=await f.app.inject({url:'/api/auth/yourspace/start?return=%2FAPI'});assert.equal(start.statusCode,302,start.body);
 const redirect=new URL(start.headers.location!);nonce=redirect.searchParams.get('nonce')!;
 const complete=await f.app.inject({url:'/api/auth/yourspace/callback?'+new URLSearchParams({state:redirect.searchParams.get('state')!,code:'synthetic-one-time-code'}),headers:{cookie:String(start.headers['set-cookie']).split(';')[0]}});assert.equal(complete.statusCode,303,complete.body);assert.equal(complete.headers.location,'/API');
 const cookies=[complete.headers['set-cookie']].flat().filter((v):v is string=>typeof v==='string');const cookie=cookies.find(v=>v.startsWith('yourwiki_v2_session='))!.split(';')[0];const session=await f.app.inject({url:'/api/account',headers:{cookie}});assert.equal(session.statusCode,200,session.body);
 const page=await f.app.inject({url:'/API',headers:{cookie}});assert.equal(page.statusCode,200,page.body);const issued=await f.post({action:'issue',label:'Signed external login','grant.wiki:documents:metadata':'1',expiresAt:'2099-01-01T00:00',csrfToken:session.json().csrf},{cookie});assert.equal(issued.statusCode,200,issued.body);const token=/value="(ywiki_[A-Za-z0-9_-]{43})"/.exec(issued.body)![1];const read=async ()=>(await f.app.inject({url:f.api,headers:{authorization:'Bearer '+token}}));const integration=async ()=>(await f.app.inject({url:'/api/integrations/documents/doc',headers:{authorization:'Bearer '+token}}));
 const startTime=Date.now();const clock=t.mock.method(Date,'now',()=>startTime);
 assert.equal((await read()).statusCode,200);assert.equal((await integration()).statusCode,200);
 unavailable=true;clock.mock.mockImplementation(()=>startTime+29_999);assert.equal((await read()).statusCode,200);assert.equal((await integration()).statusCode,200);
 clock.mock.mockImplementation(()=>startTime+30_000);assert.equal((await read()).statusCode,503);assert.equal((await integration()).statusCode,503);
 unavailable=false;admin=false;assert.equal((await read()).statusCode,401);assert.equal((await integration()).statusCode,401);
});
