import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {buildApp} from '../../apps/server/src/app.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {DocumentService} from '../../apps/server/src/documents.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
const origin='https://wiki.test';
async function fixture(t:TestContext){
 const directory=await mkdtemp(join(tmpdir(),'wiki-operation-api-')),db=(await openDatabase(':memory:')),store=await BlobStore.open(directory),codec=new FernetCodec(randomBytes(32).toString('base64url')),configs=new SecretConfigs(codec);
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('owner','owner','Owner','!','member'),('reader','reader','Reader','!','member'),('outsider','outsider','Outsider','!','member');INSERT INTO groups(id,name) VALUES('g','Group');INSERT INTO memberships VALUES('owner','g');"));
 const docs=new DocumentService(db,store),create=async ()=>(await docs.create({userId:'owner',groupId:'g',title:'Timeline.md',format:'md',parentId:null,localOnly:true},(async function*(){yield Buffer.from('# Timeline');})()));
 const {documentId:id}=await create(),{documentId:otherId}=await create();(await db.prepare('UPDATE documents SET published_revision=1 WHERE id IN (?,?)').run(id,otherId));
 (await db.prepare('UPDATE resources SET user_policies=? WHERE id=?').run(JSON.stringify({reader:{read:true,write:false,export:false}}),id));
 const owner=(await createSession(db,'owner',Date.now(),72*3600_000)),reader=(await createSession(db,'reader',Date.now(),72*3600_000)),outsider=(await createSession(db,'outsider')),second=(await createSession(db,'owner'));
 const app=(await buildApp({database:db,storage:store,contentSecrets:configs,publicUrl:origin}));t.after(async()=>{await app.close();codec.close();(await db.close());await rm(directory,{recursive:true,force:true});});
 const sessions={owner,reader,outsider,second},headers=(who:keyof typeof sessions='owner')=>({cookie:'yourwiki_v2_session='+sessions[who].token,origin,'x-csrf-token':sessions[who].csrf});
 const base='/api/documents/'+id+'/operations';
 const seed=async(who:keyof typeof sessions='owner')=>{const r=await app.inject({url:'/api/documents/'+id+'/view',headers:headers(who)});assert.equal(r.statusCode,200,r.body);assert.ok(r.json().operationTimeline);return r.json().operationTimeline as {seed:string;cursor:string;serverTime:number;expiresAt:number};};
 const open=async (token:string,since:number,who:keyof typeof sessions='owner')=>(await app.inject({method:'POST',url:base+'/open',headers:headers(who),payload:{seed:token,since}}));
 const page=async (cursor:string,limit=100,who:keyof typeof sessions='owner')=>(await app.inject({url:base+'/events?'+new URLSearchParams({cursor,limit:String(limit)}),headers:headers(who)}));
 const change=async ()=>(await db.prepare('UPDATE documents SET local_revision=local_revision+1 WHERE id=?').run(id));
 return {db,app,store,configs,id,otherId,headers,owner,reader,base,seed,open,page,change};
}

test('document readers can open a signed timeline; session, ACL and CSRF precede malformed inputs',async t=>{
 const f=await fixture(t),seed=await f.seed('reader');assert.equal(seed.expiresAt,f.reader.expiresAt);assert.ok(seed.expiresAt-seed.serverTime>24*3600_000);
 const valid=await f.open(seed.seed,seed.serverTime,'reader');assert.equal(valid.statusCode,200,valid.body);assert.deepEqual(valid.json().limits,{maxPageSize:100,retention:'no-automatic-expiry'});
 assert.equal((await f.app.inject({method:'POST',url:f.base+'/open',headers:{'content-type':'application/json'},payload:'{'})).statusCode,401);
 assert.equal((await f.app.inject({method:'POST',url:f.base+'/open',headers:{...f.headers('reader'),'x-csrf-token':'bad','content-type':'application/json'},payload:'{'})).statusCode,403);
 assert.equal((await f.app.inject({method:'POST',url:f.base+'/open',headers:{...f.headers('outsider'),'content-type':'application/json'},payload:'{'})).statusCode,404);
 assert.equal((await f.open(seed.seed,seed.serverTime-1,'reader')).statusCode,400);
 assert.equal((await f.open(seed.seed,seed.serverTime,'owner')).statusCode,400);
});

test('offline panel open survives a bootstrap request entirely lost before reaching the server, with no pre-open history',async t=>{
 const f=await fixture(t),seed=await f.seed();await delay(5);(await f.change());await delay(10);
 const since=Date.now();await delay(5);(await f.change());(await f.change());(await f.change());
 // The first open request was never sent. Resume uses the original document seed and frozen cutoff.
 const resumed=await f.open(seed.seed,since);assert.equal(resumed.statusCode,200,resumed.body);const first=resumed.json().cursor;
 const replay=await f.open(seed.seed,since);assert.equal(replay.statusCode,200,replay.body);
 const seen:any[]=[];let cursor=first,more=true;
 while(more){const response=await f.page(cursor,1);assert.equal(response.statusCode,200,response.body);const value=response.json();assert.ok(value.items.length<=1);seen.push(...value.items);cursor=value.nextCursor;more=value.hasMore;assert.ok(seen.length<100);}
 assert.ok(seen.length>=3,JSON.stringify(seen));assert.ok(seen.every(item=>item.serverTime>=since));assert.equal(new Set(seen.map(item=>item.cursor)).size,seen.length);
 for(let i=1;i<seen.length;i++)assert.ok(BigInt(seen[i].cursor)>BigInt(seen[i-1].cursor));
 assert.deepEqual((await f.page(replay.json().cursor)).json().items,seen);
 const idle=await f.page(cursor);assert.equal(idle.json().items.length,0);assert.equal(idle.json().hasMore,false);
});

test('slow or disconnected bootstrap response does not move the original cutoff on retry',async t=>{
 const f=await fixture(t);let release!:()=>void,entered!:()=>void;const waiting=new Promise<void>(r=>release=r),ready=new Promise<void>(r=>entered=r);let slow=true;
 f.app.addHook('onSend',async(r,_p,payload)=>{if(slow&&r.url===f.base+'/open'){slow=false;entered();await waiting;}return payload;});
 const seed=await f.seed(),since=seed.serverTime;
 const first=f.open(seed.seed,since).then(r=>r);await ready;(await f.change());(await f.change());
 // Retry the same original intent while its first response is still delayed.
 const retried=await f.open(seed.seed,since);assert.equal(retried.statusCode,200,retried.body);const events=(await f.page(retried.json().cursor)).json().items;assert.ok(events.length>0);
 release();assert.equal((await first).statusCode,200);
});

test('cursor is opaque and document/session-bound; limits are enforced without silently truncating catchup',async t=>{
 const f=await fixture(t),seed=await f.seed(),opened=await f.open(seed.seed,seed.serverTime),cursor=opened.json().cursor;
 assert.equal((await f.page(cursor,100,'second')).statusCode,400);
 assert.equal((await f.app.inject({url:'/api/documents/'+f.otherId+'/operations/events?'+new URLSearchParams({cursor}),headers:f.headers()})).statusCode,400);
 assert.equal((await f.page(seed.seed)).statusCode,400);
 assert.equal((await f.page(cursor.slice(0,-2)+'xx')).statusCode,400);
 for(const limit of ['0','101','-1','1e2','1.5'])assert.equal((await f.app.inject({url:f.base+'/events?'+new URLSearchParams({cursor,limit}),headers:f.headers()})).statusCode,400,limit);
 assert.equal((await f.app.inject({url:f.base+'/events?'+new URLSearchParams({cursor,extra:'x'}),headers:f.headers()})).statusCode,400);
});

test('revoked document access hides historical statuses, including when a page response was delayed',async t=>{
 const f=await fixture(t);let release!:()=>void,entered!:()=>void;const waiting=new Promise<void>(r=>release=r),ready=new Promise<void>(r=>entered=r);let slow=false;
 f.app.addHook('onSend',async(r,_p,payload)=>{if(slow&&r.url.startsWith(f.base+'/events')){slow=false;entered();await waiting;}return payload;});
 const seed=await f.seed('reader'),opened=await f.open(seed.seed,seed.serverTime,'reader');(await f.change());slow=true;
 const pending=f.page(opened.json().cursor,100,'reader').then(r=>r);await ready;
 (await f.db.prepare('UPDATE resources SET user_policies=? WHERE id=?').run(JSON.stringify({reader:{read:false,write:false,export:false}}),f.id));release();
 const response=await pending;assert.equal(response.statusCode,404,response.body);assert.equal(response.json().items,undefined);assert.equal(response.json().code,'NOT_FOUND');
 const denied=await f.page(opened.json().cursor,100,'reader');assert.equal(denied.statusCode,404);assert.equal(denied.json().items,undefined);
 (await f.db.prepare('DELETE FROM sessions WHERE user_id=?').run('owner'));assert.equal((await f.page(opened.json().cursor)).statusCode,401);
});

test('original cutoff and signed seed survive application restart and more than a day offline while the session remains valid',async t=>{
 const f=await fixture(t),seed=await f.seed(),since=seed.serverTime;await delay(5);(await f.change());(await f.change());
 await f.app.close();
 // The installation codec is stable across app instances, just as loading its key from disk is.
 const originalNow=Date.now;Date.now=()=>originalNow()+25*3600_000;
 const resumed=(await buildApp({database:f.db,storage:f.store,contentSecrets:f.configs,publicUrl:origin}));
 try{
  const opened=await resumed.inject({method:'POST',url:f.base+'/open',headers:f.headers(),payload:{seed:seed.seed,since}});assert.equal(opened.statusCode,200,opened.body);assert.equal(opened.json().expiresAt,f.owner.expiresAt);
  const response=await resumed.inject({url:f.base+'/events?'+new URLSearchParams({cursor:opened.json().cursor}),headers:f.headers()});assert.equal(response.statusCode,200,response.body);assert.ok(response.json().items.length>=2);assert.ok(response.json().items.every((item:any)=>item.serverTime>=since));
 }finally{Date.now=originalNow;await resumed.close();}
});
