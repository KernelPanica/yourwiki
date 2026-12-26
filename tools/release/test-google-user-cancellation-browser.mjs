import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {buildApp} from '../../apps/server/src/app.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';
import {ProviderConnections} from '../../apps/server/src/providers/connections.ts';
import {GoogleConnect} from '../../apps/server/src/providers/google-connect.ts';
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
async function unusedPort(){const server=createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
let resolveEntered,resolveLate,entered,late;function resetDelay(){entered=new Promise(resolve=>resolveEntered=resolve);late=new Promise(resolve=>resolveLate=resolve);}resetDelay();
const origin='http://127.0.0.1:'+await unusedPort(),db=(await openDatabase(':memory:')),codec=new FernetCodec(randomBytes(32).toString('base64url')),configs=new SecretConfigs(codec);
(await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga')"));
(await new ProviderConnections(db,configs).create('admin',{id:'google',provider:'google',label:'Drive',path:'/',folderId:null,config:{root:'folder',client_id:'client',client_secret:'synthetic-secret',refresh_token:'old-refresh',google_account_id:'account'}}));
let waiting=true,signal,discarded=0;
const connect=new GoogleConnect(db,configs,origin,{fetch:async(url,init)=>{
 const target=new URL(String(url));if(target.hostname==='oauth2.googleapis.com'){
  if(waiting){signal=init.signal;resolveEntered();return late;}
  return Response.json({access_token:'synthetic-access',refresh_token:'new-refresh',token_type:'Bearer',expires_in:3600});
 }
 return Response.json(target.pathname.endsWith('/about')?{user:{me:true,permissionId:'account'}}:{id:'folder',mimeType:'application/vnd.google-apps.folder',version:'1',ownedByMe:true,shared:true,trashed:false});
}});
const app=(await buildApp({database:db,publicUrl:origin,googleConnect:connect,siteProducts:{fetch:async()=>new Response('{}',{status:503})}})),session=(await createSession(db,'admin'));
let browser;
try{
 await app.listen({host:'127.0.0.1',port:Number(new URL(origin).port)});
 browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
 const context=await browser.newContext({locale:'en-GB'});await context.addCookies([{name:'yourwiki_v2_session',value:session.token,url:origin}]);
 const start=async()=>{const response=await context.request.post(origin+'/api/admin/google/connect/start',{headers:{origin,'x-csrf-token':session.csrf},data:{connectionId:'google',baseRevision:1}});assert.equal(response.status(),200);return new URL((await response.json()).authorizationUrl);};
 const first=await start(),state=first.searchParams.get('state'),page=await context.newPage();
 await page.goto(origin+'/api/admin/google/oauth/callback?'+new URLSearchParams({state,code:'synthetic-code'}));await entered;
 await page.getByRole('button',{name:'Cancel connection',exact:true}).click();
 await page.getByText('Connection cancelled. Choose a Google account in settings for a fresh attempt.',{exact:true}).waitFor();
 assert.equal(signal.aborted,true);assert.equal(((await db.prepare("SELECT revision FROM provider_connections WHERE id='google'").get())).revision,1);
 resolveLate(new Response(new ReadableStream({cancel(){discarded++;}}),{status:200}));await delay(20);assert.equal(discarded,1);
 assert.equal(((await db.prepare('SELECT count(*) n FROM provider_google_connect_results').get())).n,0);
 const second=await start();assert.notEqual(second.searchParams.get('state'),state);assert.notEqual(second.searchParams.get('code_challenge'),first.searchParams.get('code_challenge'));
 resetDelay();await page.goto(origin+'/api/admin/google/oauth/callback?'+new URLSearchParams({state:second.searchParams.get('state'),code:'disconnect-code'}));await entered;
 await page.goto(origin+'/api/account');
 for(let i=0;i<100&&!signal.aborted;i++)await delay(10);
 assert.equal(signal.aborted,true);assert.equal(((await db.prepare('SELECT count(*) n FROM provider_google_connect_states').get())).n,0);
 resolveLate(new Response(new ReadableStream({cancel(){discarded++;}}),{status:200}));await delay(20);assert.equal(discarded,2);
 const third=await start();assert.notEqual(third.searchParams.get('state'),second.searchParams.get('state'));
 waiting=false;await page.goto(origin+'/api/admin/google/oauth/callback?'+new URLSearchParams({state:third.searchParams.get('state'),code:'new-code'}));
 await page.getByText('Google is connected. You can return to settings.',{exact:true}).waitFor();assert.equal(((await db.prepare("SELECT revision FROM provider_connections WHERE id='google'").get())).revision,2);
 assert.equal(await page.getByRole('button',{name:'Cancel connection',exact:true}).isVisible(),false);
 console.log('Google callback browser cancellation: explicit cancel and page disconnect abort delayed provider, prevent publish, discard late responses, and fresh consent succeeds');
 await context.close();
}finally{await browser?.close();await app.close();codec.close();(await db.close());}
