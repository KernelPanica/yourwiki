import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {generateKeyPairSync,sign,randomBytes,createHash} from 'node:crypto';
import {chromium} from '../../../YourSpace/node_modules/playwright/index.mjs';
import {buildApp} from '../../apps/server/src/app.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {DocumentService} from '../../apps/server/src/documents.ts';
import {PreviewWorker} from '../../apps/server/src/worker/preview-worker.ts';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';

const temporary=await mkdtemp(join(tmpdir(),'wiki-login-return-browser-')),evidence=resolve(process.env.WIKI_BROWSER_EVIDENCE||'evidence/wiki-login-return');await mkdir(evidence,{recursive:true});
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048}),kid='synthetic-key',pending=new Map(),browserRequests=new Map(),tokens=new Map(),hops=[];
const identities={
 'browser-viewer':{preferred_username:'viewer',name:'Browser Viewer',admin:false,amr:['pwd']},
 'browser-owner':{preferred_username:'owner',name:'Browser Owner',admin:true,amr:['pwd','mfa']},
};
const readForm=async request=>{
 let body='';for await(const chunk of request)body+=chunk;
 return new URLSearchParams(body);
};
const jwt=claims=>{const data=[{alg:'RS256',kid},claims].map(x=>Buffer.from(JSON.stringify(x)).toString('base64url')).join('.');return data+'.'+sign('sha256',Buffer.from(data),privateKey).toString('base64url');};
let issuer;
const provider=createServer(async(request,response)=>{
 try{
  const url=new URL(request.url,issuer);hops.push(url.pathname);response.setHeader('content-type','application/json');
  if(url.pathname==='/.well-known/openid-configuration'){response.end(JSON.stringify({issuer,authorization_endpoint:issuer+'/oauth/authorize',token_endpoint:issuer+'/oauth/token',userinfo_endpoint:issuer+'/oauth/userinfo',jwks_uri:issuer+'/oauth/jwks',end_session_endpoint:issuer+'/oauth/logout'}));return;}
  if(url.pathname==='/oauth/jwks'){response.end(JSON.stringify({keys:[{...publicKey.export({format:'jwk'}),kid,alg:'RS256',use:'sig'}]}));return;}
  if(url.pathname==='/oauth/authorize'){
   const id=randomBytes(32).toString('base64url');
   browserRequests.set(id,url.searchParams);
   response.setHeader('content-type','text/html; charset=utf-8');
   response.end(`<!doctype html><title>Fixture sign-in</title><h1>Fixture sign-in</h1>
   <form action="/fixture/sign-in" method="post"><input type="hidden" name="request" value="${id}">
   <button name="subject" value="browser-viewer">Sign in as member</button>
   <button name="subject" value="browser-owner">Sign in as super administrator</button></form>`);
   return;
  }
  if(url.pathname==='/fixture/sign-in'&&request.method==='POST'){
   const form=await readForm(request),id=form.get('request'),params=browserRequests.get(id),subject=form.get('subject');
   assert.ok(params);assert.ok(Object.hasOwn(identities,subject));browserRequests.delete(id);
   const code=randomBytes(32).toString('base64url');
   pending.set(code,{nonce:params.get('nonce'),challenge:params.get('code_challenge'),clientId:params.get('client_id'),subject});
   const target=new URL(params.get('redirect_uri'));
   target.search=new URLSearchParams({code,state:params.get('state'),iss:issuer}).toString();
   response.writeHead(303,{location:target.href});response.end();return;
  }
  if(url.pathname==='/oauth/token'){
   const form=await readForm(request),state=pending.get(form.get('code'));assert.ok(state);pending.delete(form.get('code'));assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'),state.challenge);
   const access=randomBytes(32).toString('base64url');tokens.set(access,state.subject);const now=Math.floor(Date.now()/1000);
   response.end(JSON.stringify({token_type:'Bearer',expires_in:600,access_token:access,id_token:jwt({iss:issuer,aud:state.clientId,sub:state.subject,nonce:state.nonce,iat:now,exp:now+600,amr:identities[state.subject].amr})}));return;
  }
  if(url.pathname==='/oauth/userinfo'){
   const subject=tokens.get(String(request.headers.authorization).replace(/^Bearer /,''));
   assert.ok(subject);
   const {preferred_username,name,admin}=identities[subject];
   response.end(JSON.stringify({sub:subject,preferred_username,name,admin,yourspace_status:'active'}));return;
  }
  response.statusCode=404;response.end('{}');
 }catch(error){response.statusCode=500;response.end('{}');console.error(error);}
});
let browser;
try{
 await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));issuer='http://127.0.0.1:'+provider.address().port;
 browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
 for(const mode of ['yourspace','oidc']){
  const directory=join(temporary,mode);await mkdir(directory);const db=(await openDatabase(join(directory,'database.sqlite3'))),storage=await BlobStore.open(join(directory,'storage')),codec=new FernetCodec(randomBytes(32).toString('base64url'));
  const portServer=createServer();await new Promise(resolve=>portServer.listen(0,'127.0.0.1',resolve));const port=portServer.address().port;await new Promise(resolve=>portServer.close(resolve));const origin='http://127.0.0.1:'+port;
  (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('viewer','viewer','Browser Viewer','!','member'),('owner','owner','Owner','!','giga');INSERT INTO groups(id,name) VALUES('g','Readers');INSERT INTO memberships VALUES('viewer','g'),('owner','g');"));
  const attach=db.prepare('INSERT INTO yourspace_identities VALUES(?,?,?)');
  (await attach.run(issuer,'browser-viewer','viewer'));
  (await attach.run(issuer,'browser-owner','owner'));
  const created=await new DocumentService(db,storage).create({localOnly:true,userId:'viewer',groupId:'g',parentId:null,title:'Browser return.md',format:'md'},(async function*(){yield Buffer.from('# Browser return target\n\nOriginal document opened after sign-in.');})());
  assert.equal(await new PreviewWorker(db,storage).runOnce(),'published');
  const app=(await buildApp({database:db,storage,publicUrl:origin,webRoot:process.env.WIKI_WEB_ROOT||resolve('apps/web/dist'),contentSecrets:new SecretConfigs(codec),yourspaceLogin:{mode,issuer,clientId:mode==='oidc'?'Wiki.Client':'yourwiki-local',clientSecret:'synthetic-secret'},siteProducts:{fetch:async()=>new Response('{}',{status:503})}}));
  const context=await browser.newContext({locale:'en-US',viewport:{width:1280,height:900}}),page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
  try{
   await app.listen({host:'127.0.0.1',port});
   const target='/documents/'+created.documentId+'?filter=a%20b&share=opaque%2Btoken#heading-2';
   await page.goto(origin+target);const login=page.getByRole('link',{name:mode==='oidc'?'Sign in with your organization':'Sign in with YourSpace',exact:true});await login.waitFor();
   const href=await login.getAttribute('href');assert.equal(new URL(href,origin).searchParams.get('return'),target);
   assert.equal(await page.evaluate(()=>location.pathname+location.search+location.hash),target);
   await page.screenshot({path:join(evidence,mode+'-anonymous.png'),fullPage:true});
   await login.click();
   await page.getByRole('button',{name:'Sign in as member'}).click();
   await page.waitForURL(origin+target);await page.getByRole('heading',{name:'Browser return.md',exact:true}).waitFor();await page.getByText('Original document opened after sign-in.',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>location.pathname+location.search+location.hash),target);assert.deepEqual(errors,[]);
   await page.screenshot({path:join(evidence,mode+'-returned.png'),fullPage:true});
   console.log(mode+': actual anonymous Wiki entry + rendered login href + HTTP authorization/token/userinfo/callback + document view PASS; issuer is a local synthetic RS256 fixture');
   for(const [role,status] of [['super administrator',200],['member',403]]){
    const guest=await browser.newContext(),management=await guest.newPage();
    try {
     const entry=await management.goto(origin+'/API');
     assert.equal(entry?.status(),200);
     assert.equal(new URL(management.url()).origin,issuer);
     assert.equal(new URL(management.url()).pathname,'/oauth/authorize');
     const button=management.getByRole('button',{name:'Sign in as '+role});
     const [returned]=await Promise.all([
      management.waitForResponse(response=>response.url()===origin+'/API'),
      button.click(),
     ]);
     await management.waitForURL(origin+'/API');
     assert.equal(returned.status(),status,mode+': /API after sign-in as '+role);
     if(status===200){
      await management.getByRole('heading',{name:'Ключи API',exact:true}).waitFor();
      assert.equal(await management.getByRole('button',{name:'Выдать ключ',exact:true}).isEnabled(),true);
      assert.equal(await management.locator('form[action="/API"] input[name="csrfToken"]').count(),1);
      assert.equal(await management.locator('form[action="/API"] input[name="label"]').count(),1);
     }else{
      assert.equal((await returned.json()).code,'ACCESS_DENIED');
      assert.equal(await management.locator('form[action="/API"]').count(),0);
     }
     console.log(mode+': guest /API → provider sign-in → /API, '+role+' HTTP '+status+' PASS');
    }finally{await guest.close();}
   }
  }finally{await context.close();await app.close();(await db.close());codec.close();}
 }
 assert.ok(hops.includes('/oauth/authorize')&&hops.includes('/oauth/token')&&hops.includes('/oauth/userinfo'));console.log('Screenshots: '+evidence);
}finally{await browser?.close();await new Promise(resolve=>provider.close(resolve));await rm(temporary,{recursive:true,force:true});}
