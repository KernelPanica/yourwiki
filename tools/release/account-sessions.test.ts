import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from '../../apps/server/node_modules/fastify/fastify.js';
const source=process.env.YOURWIKI_TEST_SERVER_SOURCE??new URL('../../apps/server/src/',import.meta.url).href;
const {openDatabase}=await import(new URL('database.ts',source).href) as typeof import('../../apps/server/src/database.ts');
const {registerAuth}=await import(new URL('auth/routes.ts',source).href) as typeof import('../../apps/server/src/auth/routes.ts');
const {authenticateSession,createSession,tokenHash}=await import(new URL('auth/sessions.ts',source).href) as typeof import('../../apps/server/src/auth/sessions.ts');

const origin='https://wiki.test';
async function fixture(t:any){
 const db=(await openDatabase(':memory:'));
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('a','alice','Alice','!','member'),('b','bob','Bob','!','giga')"));
 const current=(await createSession(db,'a',Date.now(),undefined,'Chrome/131.0 (Android)')),other=(await createSession(db,'a',Date.now(),undefined,'Firefox/128.0 (Linux)')),foreign=(await createSession(db,'b')),expired=(await createSession(db,'a',Date.now()-2000,1000));
 const app=(await Fastify());registerAuth(app,db,origin);
 t.after(async()=>{await app.close();(await db.close());});
 const headers={cookie:'yourwiki_v2_session='+current.token,origin,'x-csrf-token':current.csrf};
 return {db,app,current,other,foreign,expired,headers};
}
test('lists only own active sessions with current marker and no credentials',async t=>{
 const f=await fixture(t),r=await f.app.inject({url:'/api/account/sessions',headers:f.headers});
 assert.equal(r.statusCode,200);assert.equal(r.headers['cache-control'],'no-store');
 const {items}=r.json();assert.equal(items.length,2);assert.equal(items.filter((s:any)=>s.current).length,1);
 assert.equal(items.find((s:any)=>s.current).deviceLabel,'Chrome · Android');assert.equal(items.find((s:any)=>!s.current).deviceLabel,'Firefox · Linux');assert.ok(!r.body.includes('131.0'));
 assert.ok(items.every((s:any)=>s.expiresAt>Date.now()&&/^[a-f0-9]{64}$/.test(s.id)));
 for(const s of [f.current,f.other,f.foreign,f.expired]){assert.ok(!r.body.includes(s.token));assert.ok(!r.body.includes(tokenHash(s.token)));assert.ok(!r.body.includes(s.csrf));}
 assert.equal((await f.app.inject('/api/account/sessions')).statusCode,401);
});
test('single-session revocation requires CSRF and cannot cross account boundary',async t=>{
 const f=await fixture(t),items=(await f.app.inject({url:'/api/account/sessions',headers:f.headers})).json().items;
 const id=items.find((s:any)=>!s.current).id,path='/api/account/sessions/'+id;
 for(const headers of [{...f.headers,origin:'https://evil.test'},{...f.headers,'x-csrf-token':'wrong'}])assert.equal((await f.app.inject({method:'DELETE',url:path,headers})).statusCode,403);
 const foreignHeaders={cookie:'yourwiki_v2_session='+f.foreign.token,origin,'x-csrf-token':f.foreign.csrf};
 assert.equal((await f.app.inject({method:'DELETE',url:path,headers:foreignHeaders})).statusCode,404);
 const r=await f.app.inject({method:'DELETE',url:path,headers:f.headers});assert.equal(r.statusCode,200);assert.equal(r.json().signedOut,false);
 assert.equal((await authenticateSession(f.db,f.other.token)),null);assert.ok((await authenticateSession(f.db,f.current.token)));assert.ok((await authenticateSession(f.db,f.foreign.token)));
 assert.equal(((await f.db.prepare("SELECT count(*) n FROM administration_audit WHERE action='session.revoke' AND actor_id='a'").get()) as {n:number}).n,1);
});
test('revoke all invalidates every own session, clears cookie, preserves other users',async t=>{
 const f=await fixture(t),r=await f.app.inject({method:'DELETE',url:'/api/account/sessions',headers:f.headers});
 assert.equal(r.statusCode,200);assert.equal(r.json().signedOut,true);assert.match(String(r.headers['set-cookie']),/Max-Age=0/);
 assert.equal(((await f.db.prepare("SELECT count(*) n FROM sessions WHERE user_id='a'").get()) as {n:number}).n,0);assert.ok((await authenticateSession(f.db,f.foreign.token)));
 assert.equal(((await f.db.prepare("SELECT count(*) n FROM administration_audit WHERE action='session.revoke-all' AND actor_id='a'").get()) as {n:number}).n,1);
 assert.equal((await f.app.inject({url:'/api/account/sessions',headers:f.headers})).statusCode,401);
});
test('revoking current session signs out and session handles cannot authenticate',async t=>{
 const f=await fixture(t),items=(await f.app.inject({url:'/api/account/sessions',headers:f.headers})).json().items,id=items.find((s:any)=>s.current).id;
 assert.equal((await authenticateSession(f.db,id)),null);
 const r=await f.app.inject({method:'DELETE',url:'/api/account/sessions/'+id,headers:f.headers});
 assert.equal(r.statusCode,200);assert.equal(r.json().signedOut,true);assert.match(String(r.headers['set-cookie']),/Max-Age=0/);assert.ok((await authenticateSession(f.db,f.other.token)));
});
test('revoke others preserves the current session and anyone else',async t=>{
 const f=await fixture(t),url='/api/account/sessions/others';
 assert.equal((await f.app.inject({method:'DELETE',url,headers:{...f.headers,'x-csrf-token':'wrong'}})).statusCode,403);
 const response=await f.app.inject({method:'DELETE',url,headers:f.headers});
 assert.equal(response.statusCode,200);assert.equal(response.json().signedOut,false);
 assert.equal(response.headers['set-cookie'],undefined);
 assert.equal((await authenticateSession(f.db,f.other.token)),null);assert.ok((await authenticateSession(f.db,f.current.token)));assert.ok((await authenticateSession(f.db,f.foreign.token)));
 assert.deepEqual((await f.app.inject({url:'/api/account/sessions',headers:f.headers})).json().items.map((s:{current:boolean})=>s.current),[true]);
});
