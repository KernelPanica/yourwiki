import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {openDatabase} from '../../apps/server/src/database.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';
import {ProviderConnections} from '../../apps/server/src/providers/connections.ts';
import {OAuthRefreshes} from '../../apps/server/src/providers/oauth-refresh.ts';
import {GoogleConnect} from '../../apps/server/src/providers/google-connect.ts';
for(const previous of ['complete','unknown'] as const)test(`reconnect preserves a ${previous} refresh receipt and admits the newly consented credential`,async t=>{
 const db=(await openDatabase(':memory:')),codec=new FernetCodec(randomBytes(32).toString('base64url')),configs=new SecretConfigs(codec);
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Admin','!','giga')"));
 (await new ProviderConnections(db,configs).create('admin',{id:'google',provider:'google',label:'Drive',path:'/',folderId:null,config:{root:'folder',client_id:'client',client_secret:'synthetic-secret',refresh_token:'old-refresh',google_account_id:'account'}}));
 const refreshes=new OAuthRefreshes(db,configs),old=(await refreshes.claim('google',1))!;(await old.dispatch());if(previous==='unknown')(await old.unknown());else (await old.accept());
 const receipt=(await db.prepare('SELECT * FROM provider_oauth_refreshes').get());
 let exchanges=0;const request:typeof fetch=async(url,init)=>{
  const target=new URL(String(url));
  if(target.hostname==='oauth2.googleapis.com'){exchanges++;assert.equal(init?.method,'POST');return Response.json({access_token:'synthetic-access',refresh_token:'new-refresh',token_type:'Bearer',expires_in:3600});}
  assert.equal(target.hostname,'www.googleapis.com');assert.equal(init?.method,'GET');
  return Response.json(target.pathname.endsWith('/about')?{user:{me:true,permissionId:'account'}}:{id:'folder',mimeType:'application/vnd.google-apps.folder',version:'1',ownedByMe:true,shared:true,trashed:false});
 };
 const connect=new GoogleConnect(db,configs,'https://wiki.test',{fetch:request});t.after(async()=>{await connect.close();codec.close();(await db.close());});
 const session=(await createSession(db,'admin')),actor={sessionToken:session.token,csrf:session.csrf},state=new URL((await connect.begin({...actor,connectionId:'google',baseRevision:1})).authorizationUrl).searchParams.get('state')!;
 const input={...actor,state,code:'synthetic-code'},result=await connect.complete(input);
 assert.equal(result.revision,2);assert.deepEqual((await db.prepare('SELECT * FROM provider_oauth_refreshes').get()),receipt);
 assert.equal(configs.decrypt(((await db.prepare("SELECT encrypted_config FROM provider_connections WHERE id='google'").get()) as any).encrypted_config).refresh_token,'new-refresh');
 assert.deepEqual(await connect.complete(input),result);assert.equal(exchanges,1);
 assert.ok((await refreshes.claim('google',2)));assert.equal(((await db.prepare('SELECT state FROM provider_oauth_refreshes').get()) as any).state,'reserved');
 await assert.rejects(async ()=>(await db.prepare('DELETE FROM provider_oauth_refreshes').run()),/retained/);
});
