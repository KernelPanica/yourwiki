import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const source=process.env.YOURSPACE_SOURCE??'/home/kernelpanica/Projects/YourSpace';
const {service}=await import(pathToFileURL(source+'/test/helpers.ts').href);
test('YourSpace releases the verified Google binding only with the requested scope, never contact email or OAuth tokens',async t=>{
 const {app}=await service(t),ctx=app.ctx,user=ctx.accounts.activeUser('kim');
 ctx.db.prepare('INSERT INTO google_links(user_id,subject,email,linked_at) VALUES(?,?,?,?)').run('kim','google-kim','google-kim@example.test',Date.now());
 const regular=ctx.oidc.claims(user,'openid profile email');assert.equal('yourspace_google' in regular,false);
 const shared=ctx.oidc.claims(user,'openid profile email google_identity');
 assert.deepEqual(shared.yourspace_google,{sub:'google-kim',email:'google-kim@example.test',email_verified:true});
 assert.equal('access_token' in shared.yourspace_google,false);assert.equal('refresh_token' in shared.yourspace_google,false);
 ctx.db.prepare("DELETE FROM google_links WHERE user_id='kim'").run();assert.equal(ctx.oidc.claims(user,'openid google_identity').yourspace_google,null);
 assert.ok(ctx.oidc.discovery().scopes_supported.includes('google_identity'));
});
