import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const helpers=process.env.YOURSPACE_SOURCE ? pathToFileURL(process.env.YOURSPACE_SOURCE+'/test/helpers.ts') : new URL('../../../YourSpace/test/helpers.ts',import.meta.url);
const {service,Browser,pkce}=await import(helpers.href);
test('YourSpace releases the verified Google binding only with the approved scope, never contact email or OAuth tokens',async t=>{
 const {app}=await service(t),ctx=app.ctx,redirect='https://wiki.example.test/api/auth/yourspace/callback';
 const {secret}=await ctx.oidc.addClient({id:'yourwiki',name:'YourWiki',redirectUris:[redirect],allowedScopes:['openid','profile','email','groups','google_identity']});
 (await ctx.db.prepare('INSERT INTO google_links(user_id,subject,email,linked_at) VALUES(?,?,?,?)').run('kim','google-kim','google-kim@example.test',Date.now()));
 const browser=new Browser(app);await browser.login('kim');
 async function claims(scope:string){
  const p=pkce(),authorized=await browser.get('/oauth/authorize?'+new URLSearchParams({response_type:'code',client_id:'yourwiki',redirect_uri:redirect,scope,state:'google-test',code_challenge:p.challenge,code_challenge_method:'S256'}));
  assert.equal(authorized.statusCode,303,authorized.body);const code=new URL(String(authorized.headers.location)).searchParams.get('code');assert.ok(code);
  const response=await app.inject({method:'POST',url:'/oauth/token',headers:{authorization:'Basic '+Buffer.from('yourwiki:'+secret).toString('base64'),'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:redirect,code_verifier:p.verifier}).toString()});
  assert.equal(response.statusCode,200,response.body);const info=await app.inject({url:'/oauth/userinfo',headers:{authorization:'Bearer '+response.json().access_token}});assert.equal(info.statusCode,200,info.body);return info.json();
 }
 const regular=await claims('openid profile email');assert.equal('yourspace_google' in regular,false);
 const shared=await claims('openid profile email google_identity');
 assert.deepEqual(shared.yourspace_google,{sub:'google-kim',email:'google-kim@example.test',email_verified:true});
 assert.equal('access_token' in shared.yourspace_google,false);assert.equal('refresh_token' in shared.yourspace_google,false);
 (await ctx.db.prepare("DELETE FROM google_links WHERE user_id='kim'").run());assert.equal((await claims('openid google_identity')).yourspace_google,null);
 assert.ok(ctx.oidc.discovery().scopes_supported.includes('google_identity'));
});
