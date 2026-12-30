import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {hashApiKey} from '../../apps/server/node_modules/@yourworkspace/api-keys/dist/index.js';
import {openDatabase} from '../../apps/server/src/database.ts';
import {buildApp} from '../../apps/server/src/app.ts';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';

const helpers=process.env.YOURSPACE_SOURCE ? pathToFileURL(process.env.YOURSPACE_SOURCE+'/test/helpers.ts') : new URL('../../../YourSpace/test/helpers.ts',import.meta.url);
const {service, Browser, origin:issuer, pkce}=await import(helpers.href);
const internal='/api/internal/integrations/documents';
const external='/api/integrations/documents';
const integrationOrigin='http://yourspace:3200';
const wikiOrigin='https://wiki.example.test';

async function fixture(t:TestContext, enabled=true) {
  let now=Date.now();
  const {app:space,db:spaceDb}=await service(t,{now:()=>now});
  const central=new Browser(space);
  const register=async(id:string)=>{
    const callback='https://'+id+'.example.test/callback';
    const {secret}=await space.ctx.oidc.addClient({id,name:id,redirectUris:[callback]});
    return {id,callback,secret,basic:'Basic '+Buffer.from(id+':'+secret).toString('base64')};
  };
  const wiki=await register('yourwiki'),task=await register('yourtask'),other=await register('yourdash');
  await central.login('kim');
  const post=async(path:string,basic:string,fields:Record<string,string>)=>space.inject({
    method:'POST',url:path,headers:{authorization:basic,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams(fields).toString(),
  });
  const signIn=async(client:typeof task)=>{
    const p=pkce(),params=new URLSearchParams({client_id:client.id,redirect_uri:client.callback,response_type:'code',
      scope:'openid profile',code_challenge:p.challenge,code_challenge_method:'S256',state:'synthetic'});
    const authorized=await central.get('/oauth/authorize?'+params);
    const code=new URL(authorized.headers.location!).searchParams.get('code');
    assert.ok(code);
    const response=await post('/oauth/token',client.basic,{grant_type:'authorization_code',code,code_verifier:p.verifier,redirect_uri:client.callback});
    assert.equal(response.statusCode,200);
    return response.json().access_token as string;
  };
  const taskSession=await signIn(task),otherSession=await signIn(other);
  const exchange=async (subjectToken=taskSession,basic=task.basic,audience='yourwiki')=>(await post('/oauth/token',basic,{
    grant_type:'urn:ietf:params:oauth:grant-type:token-exchange',
    subject_token:subjectToken,subject_token_type:'urn:ietf:params:oauth:token-type:access_token',audience,scope:'wiki:documents',
  }));
  const delegated=await exchange();
  assert.equal(delegated.statusCode,200);
  const accessToken=delegated.json().access_token as string;
  const db=(await openDatabase(':memory:')),codec=new FernetCodec(randomBytes(32).toString('base64url'));
  (await db.exec(`INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES
    ('reader','reader','Reader','!','member'), ('boss','boss','Fixture owner','!','member'), ('owner','owner','Owner','!','member');
    INSERT INTO groups(id,name) VALUES('g','Group');
    INSERT INTO memberships VALUES('reader','g'),('boss','g');
    INSERT INTO resources(id,kind,owner_id,group_id,inherit_permissions,policy)
    VALUES('linked','document','owner','g',0,'{"owner":{"read":true,"write":true},"group":{"read":true,"write":false}}');
    INSERT INTO documents(id,title,format,created_at) VALUES('linked','Live title.md','md',1);`));
  for(const [sub,id] of [['kim','reader'],['boss','boss']])(await db.prepare('INSERT INTO yourspace_identities VALUES(?,?,?)').run(issuer,sub,id));
  const calls:string[]=[];
  let override:Record<string,unknown>|undefined;
  const fetchFromSpace:typeof fetch=async(url,init={})=>{
    const target=new URL(String(url));
    assert.equal(target.origin,integrationOrigin);
    assert.equal(init.redirect,'error');
    calls.push(target.pathname);
    const response=await space.inject({url:target.pathname,method:'POST',headers:init.headers as Record<string,string>,payload:String(init.body)});
    return new Response(override ? JSON.stringify({...response.json(),...override}) : response.body,{
      status:response.statusCode,headers:{'content-type':String(response.headers['content-type']??'application/json')},
    });
  };
  const app=(await buildApp({database:db,publicUrl:wikiOrigin,contentSecrets:new SecretConfigs(codec),
    yourspaceLogin:{issuer,clientId:wiki.id,clientSecret:wiki.secret,fetch:fetchFromSpace,
      integrationOrigin,integrationBearer:enabled,integrationExternalBearer:enabled}}));
  t.after(async()=>{await app.close();(await db.close());codec.close();});
  const read=async (prefix:string,token?:string,suffix='/linked',cookie?:string)=>(await app.inject({
    url:prefix+suffix,headers:{...(token?{authorization:'Bearer '+token}:{}),...(cookie?{cookie}:{})},
  }));
  return {app,db,space,spaceDb,central,taskSession,otherSession,other,exchange,accessToken,read,calls,
    now:()=>now, setOverride:(claims?:Record<string,unknown>)=>{override=claims;}, advance:(ms:number)=>{now+=ms;}};
}

test('disabled integration denies both token classes without calling the issuer',async t=>{
  const f=await fixture(t,false);
  assert.equal((await f.read(internal,f.accessToken)).statusCode,401);
  assert.equal((await f.read(external,'yse_'+ 'a'.repeat(43))).statusCode,401);
  assert.equal(f.calls.length,0);
});

test('internal metadata requires a real YourTask delegation to Wiki and live document ACL',async t=>{
  const f=await fixture(t);
  const allowed=await f.read(internal,f.accessToken);
  assert.equal(allowed.statusCode,200);
  assert.equal(allowed.json().id,'linked');
  assert.equal(allowed.json().access,'read');
  assert.equal(allowed.headers['cache-control'],'no-store');
  assert.equal((await f.read(external,f.accessToken)).statusCode,401);
  assert.equal((await f.read(internal,f.taskSession)).statusCode,401);
  assert.equal((await f.read(internal,f.otherSession)).statusCode,401);
  assert.notEqual((await f.exchange(f.otherSession,f.other.basic)).statusCode,200);
  assert.notEqual((await f.exchange(f.taskSession,undefined,'yourdash')).statusCode,200);
  for(const change of [{aud:'yourdash'},{client_id:'yourdash'},{scope:null},{iss:'https://other.invalid'},
    {exp:Math.floor(Date.now()/1000)-1},{token_type:null},{sub:''}]) {
    f.setOverride(change);
    assert.equal((await f.read(internal,f.accessToken)).statusCode,401);
  }
  f.setOverride();
  (await f.db.prepare("UPDATE users SET admin_role='simple' WHERE id='reader'").run());
  assert.equal((await f.read(internal,f.accessToken)).statusCode,401);
  (await f.db.prepare("UPDATE users SET admin_role='member' WHERE id='reader'").run());
  (await f.db.prepare("DELETE FROM memberships WHERE user_id='reader'").run());
  assert.equal((await f.read(internal,f.accessToken)).json().state,'unavailable');
  (await f.db.prepare("INSERT INTO memberships VALUES('reader','g')").run());
  await f.spaceDb.prepare("UPDATE users SET active=0 WHERE id='kim'").run();
  assert.equal((await f.read(internal,f.accessToken)).statusCode,401);
});

test('only a currently MFA-verified Space session can search as a Wiki administrator',async t=>{
  const f=await fixture(t);
  await f.db.prepare("UPDATE users SET admin_role='simple' WHERE id='reader'").run();
  await f.db.prepare("UPDATE documents SET local_revision=1,published_revision=1 WHERE id='linked'").run();
  const path='/search?resources=1&q=Live';
  const challenge=await f.read(internal,f.accessToken,path);
  assert.equal(challenge.statusCode,401);
  assert.match(String(challenge.headers['www-authenticate']),/acr_values="mfa"/);
  await f.spaceDb.prepare("UPDATE sessions SET mfa=1 WHERE user_id='kim'").run();
  const token=(await f.exchange()).json().access_token as string;
  const found=await f.read(internal,token,path);
  assert.equal(found.statusCode,200,found.body);
  assert.equal(found.json().items[0]?.id,'linked');
  await f.spaceDb.prepare("DELETE FROM sessions WHERE user_id='kim'").run();
  assert.equal((await f.read(internal,token,path)).statusCode,401);
});

test('external metadata requires a real Space superadmin token for that operation and current Wiki permissions',async t=>{
  const f=await fixture(t);
  const metadata='wiki:documents:metadata';
  const suffix='/resolve?'+new URLSearchParams({url:wikiOrigin+'/documents/linked'});
  const boss=new Browser(f.space);
  await boss.login('boss');
  assert.ok((await boss.secondFactor()).codes.length);
  // Historical credentials are seeded directly: Wiki must keep verifying these
  // after Space stops issuing cross-product keys.
  const historical=async()=>{
    const token='yse_'+randomBytes(32).toString('base64url'),now=Math.floor(f.now()/1000)*1000;
    await f.spaceDb.prepare('INSERT INTO external_api_tokens(id,token_hash,audience,operations,owner_id,created_at,expires_at) VALUES(?,?,?,?,?,?,?)').run(randomUUID(),hashApiKey(token),'yourwiki',JSON.stringify([metadata]),'boss',now,now+3_600_000);
    return token;
  };
  const token=await historical();
  const allowed=await f.read(external,token);
  assert.equal(allowed.statusCode,200);
  assert.equal(allowed.json().id,'linked');
  assert.equal((await f.read(external,token,suffix)).statusCode,401,'different operation');
  assert.equal((await f.read(internal,token)).statusCode,401,'external token cannot open internal API');
  for(const change of [{aud:'yourdash'},{operation:'wiki:documents:resolve'},{exp:0},{active:false}]) {
    f.setOverride(change);
    assert.equal((await f.read(external,token)).statusCode,401);
  }
  f.setOverride();
  (await f.db.prepare("DELETE FROM memberships WHERE user_id='boss'").run());
  assert.equal((await f.read(external,token)).json().state,'unavailable');
  (await f.db.prepare("INSERT INTO memberships VALUES('boss','g')").run());
  const id=(await f.space.ctx.externalTokens.list())[0].id;
  await f.space.ctx.externalTokens.revoke('boss',id);
  assert.equal((await f.read(external,token)).statusCode,401);
  const expiring=await historical();
  f.advance(3_600_001);
  assert.equal((await f.read(external,expiring)).statusCode,401);
  const active=await historical();
  await f.spaceDb.exec("UPDATE users SET role='superadmin' WHERE id='kim'; UPDATE users SET role='member' WHERE id='boss'");
  assert.equal((await f.read(external,active)).statusCode,401);
});
