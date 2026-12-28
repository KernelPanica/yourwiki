import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {openDatabase} from '../src/database.ts';
import {registerAuth} from '../src/auth/routes.ts';
import {createSession} from '../src/auth/sessions.ts';
import {siteSwitcher} from '../src/site-switcher.ts';

(test('account returns its linked subject for accent scope even for a local session',async t=>{
 const db=(await openDatabase(':memory:')),app=Fastify();
 t.after(async()=>{await app.close();(await db.close());});
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('local-reader','reader','Reader','!','member'),('other-reader','other','Other','!','member')"));
 (await db.prepare('INSERT INTO yourspace_identities(issuer,subject,user_id) VALUES(?,?,?)').run('https://space.test','central-reader','local-reader'));
 (await db.prepare('INSERT INTO yourspace_identities(issuer,subject,user_id) VALUES(?,?,?)').run('https://other.test','other-issuer-reader','local-reader'));
 registerAuth(app,db,'https://wiki.test',{yourspace:'https://space.test'});
 const session=(await createSession(db,'local-reader'));
 const result=await app.inject({url:'/api/account',headers:{cookie:'yourwiki_v2_session='+session.token}});
 assert.equal(result.statusCode,200);
 assert.equal(result.json().user.yourspaceSubject,'central-reader');
 assert.equal(result.json().yourspace,undefined);
 const otherSession=(await createSession(db,'other-reader'));
 const other=await app.inject({url:'/api/account',headers:{cookie:'yourwiki_v2_session='+otherSession.token}});
 assert.equal(other.statusCode,200);
 assert.equal(other.json().user.yourspaceSubject,undefined);
 assert.equal((await app.inject('/api/account')).statusCode,401);
}));

(test('Wiki trigger and current row share accent variables while other rows keep the default',()=>{
 const html=siteSwitcher([{id:'yourspace',name:'YourSpace',url:'https://space.test',logo:'',description:{ru:'Люди',en:'People'}}],'https://space.test','en');
 assert.equal((html.match(/data-wiki-book/g)??[]).length,2);
 assert.match(html,/<summary class="appswitch-trigger">[\s\S]*?fill="var\(--yws-brand-tile,/);
 assert.match(html,/<a class="appswitch-item" data-shell-product-id="yourwiki" data-shell-current="true" href="\/" aria-current="true"><svg/);
 assert.match(html,/<a class="appswitch-item" data-shell-product-id="yourspace" style="--yws-brand-tile:#565449;--yws-brand-foreground:#FFFBF4"/);
}));
