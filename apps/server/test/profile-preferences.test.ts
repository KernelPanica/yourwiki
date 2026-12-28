import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/database.ts';
import {buildApp} from '../src/app.ts';
import {createSession} from '../src/auth/sessions.ts';

(test('ordinary members persist interface preferences including TUI without changing access',async t=>{
 const db=(await openDatabase(':memory:'));
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('reader','reader','Reader','!','member');INSERT INTO groups(id,name) VALUES('g','Readers');INSERT INTO memberships VALUES('reader','g');"));
 const app=(await buildApp({database:db,publicUrl:'https://wiki.test'})),session=(await createSession(db,'reader'));
 t.after(async()=>{await app.close();(await db.close());});
 const headers={cookie:'yourwiki_v2_session='+session.token,origin:'https://wiki.test','x-csrf-token':session.csrf};
 let preferences=(await app.inject({url:'/api/account/preferences',headers})).json();
 for(const theme of ['light','dark','terminal','auto']){
  const saved=await app.inject({method:'PUT',url:'/api/account/preferences',headers,payload:{...preferences,theme,language:'ru',animations:true,baseRevision:preferences.revision}});
  assert.equal(saved.statusCode,200,saved.body);preferences=saved.json();
  const persisted=(await app.inject({url:'/api/account/preferences',headers})).json();
  assert.equal(persisted.theme,theme);assert.equal(persisted.language,'ru');assert.equal(persisted.animations,1);
 }
 const stale=await app.inject({method:'PUT',url:'/api/account/preferences',headers,payload:{...preferences,theme:'light',animations:false,baseRevision:0}});
 assert.equal(stale.statusCode,409,stale.body);
 assert.equal((await app.inject({url:'/api/account/preferences',headers})).json().theme,'auto');
 assert.deepEqual((await db.prepare('SELECT * FROM memberships').all()),[{user_id:'reader',group_id:'g'}]);
 assert.equal(((await db.prepare('SELECT admin_role FROM users WHERE id=?').get('reader')) as any).admin_role,'member');
 const forbidden=await app.inject({method:'PUT',url:'/api/account/preferences',headers:{...headers,'x-csrf-token':'invalid'},payload:{...preferences,animations:false,baseRevision:preferences.revision}});
 assert.equal(forbidden.statusCode,403,forbidden.body);
}));
