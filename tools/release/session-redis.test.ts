// Run with YOURWIKI_TEST_REDIS_URL pointing to an isolated real Redis/Valkey server.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,cp,rm,symlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
const url=process.env.YOURWIKI_TEST_REDIS_URL;
test('Redis sessions: cross-process visibility, TTL, revocation, namespaces and outage', {skip:!url},async()=>{
 const base=new URL('../../apps/server/',import.meta.url).pathname;
 const root=await mkdtemp(join(base,'.session-redis-test-'));
 try{
  const installedDriver=join(base,'node_modules/@redis/client');
  const driver=existsSync(installedDriver)?installedDriver:new URL('../cache-redis/node_modules/@redis/client',import.meta.url).pathname;
  assert.ok(existsSync(driver),'Install the optional Wiki Redis test dependency in tools/cache-redis');
  await mkdir(join(root,'node_modules/@redis'),{recursive:true});
  await symlink(driver,join(root,'node_modules/@redis/client'),'dir');
  await cp(join(base,'src'),join(root,'src'),{recursive:true});
  await writeFile(join(root,'src/auth/installed-session-store.ts'),"export {sessionType,sessionStore} from './session-stores/redis.ts';\n");
  const database=join(root,'workspace.sqlite3');
  const env={...process.env,YOURWIKI_SESSION_TYPE:'redis',YOURWIKI_SESSION_URL:url,YOURWIKI_SESSION_NAMESPACE:'integration-'+process.pid};
  execFileSync(process.execPath,[new URL('./account-sessions.test.ts',import.meta.url).pathname],{
   env:{...env,YOURWIKI_TEST_SERVER_SOURCE:pathToFileURL(join(root,'src')+'/').href},stdio:'inherit',timeout:30000,
  });
  const run=(source:string,override:Record<string,string>={})=>execFileSync(process.execPath,['--input-type=module','-e',`import {openDatabase,transaction} from '${root}/src/database.ts';import {createSession,authenticateSession,authenticateCsrfProof,revokeSession,tokenHash} from '${root}/src/auth/sessions.ts';import assert from 'node:assert/strict';const db=await openDatabase('${database}');try{${source}}finally{await db.close();}`],{env:{...env,...override},encoding:'utf8',stdio:'pipe',timeout:30000}).trim();
  const token=run(`(await db.exec("INSERT INTO users(id,username,display_name,password_hash) VALUES('u','u','U','!')"));const s=(await createSession(db,'u'));assert.ok((await authenticateSession(db,s.token)));assert.ok((await authenticateCsrfProof(db,s.csrf)));assert.equal((await db.prepare('SELECT csrf_hash FROM sessions WHERE token_hash=?').get(tokenHash(s.token))).csrf_hash,'!redis');console.log(s.token);`);
  run(`assert.ok((await authenticateSession(db,'${token}')));`);
  const integrated=source=>execFileSync(process.execPath,['--input-type=module','-e',`import {openDatabase} from '${base}src/database.ts';import {createSession,authenticateSession} from '${base}src/auth/sessions.ts';import assert from 'node:assert/strict';const db=await openDatabase('${database}');try{${source}}finally{await db.close();}`],{env:{...process.env,YOURWIKI_DATABASE_TYPE:'integrated',YOURWIKI_SESSION_TYPE:'integrated',YOURWIKI_SESSION_URL:'',YOURWIKI_SESSION_URL_FILE:''},encoding:'utf8',stdio:'pipe'}).trim();
  integrated(`assert.equal((await authenticateSession(db,'${token}')),null);`);
  const legacy=integrated(`console.log((await createSession(db,'u')).token);`);
  run(`assert.equal((await authenticateSession(db,'${legacy}')),null);`);

  run(`assert.equal((await authenticateSession(db,'${token}')),null);`,{YOURWIKI_SESSION_NAMESPACE:'other-'+process.pid});
  run(`(await revokeSession(db,'${token}'));assert.equal((await authenticateSession(db,'${token}')),null);`);
  run(`assert.equal((await authenticateSession(db,'${token}')),null);`);
  const short=run(`console.log((await createSession(db,'u',Date.now(),600)).token);`);
  await new Promise(resolve=>setTimeout(resolve,750));
  run(`assert.equal((await authenticateSession(db,'${short}')),null);`);
  const active=run(`console.log((await createSession(db,'u')).token);`);
  run(`(await transaction(db,async()=>(await db.prepare('DELETE FROM sessions WHERE token_hash=?').run(tokenHash('${active}')))));`);
  run(`assert.equal((await authenticateSession(db,'${active}')),null);`);
  const invalidated=run(`console.log((await createSession(db,'u')).token);`);
  run(`(await db.prepare('UPDATE users SET active=0 WHERE id=?').run('u'));assert.equal((await authenticateSession(db,'${invalidated}')),null);(await db.prepare('UPDATE users SET active=1 WHERE id=?').run('u'));`);
  run(`const {BlobStore}=await import('${root}/src/storage/blobs.ts');const {DocumentService}=await import('${root}/src/documents.ts');const {OfficeSessions}=await import('${root}/src/office/sessions.ts');const {OfficeOpenings}=await import('${root}/src/office/openings.ts');const {createClient}=await import('${root}/node_modules/@redis/client/dist/index.js');const control=createClient({url:process.env.YOURWIKI_SESSION_URL});control.on('error',()=>{});await control.connect();(await db.exec("INSERT INTO groups(id,name) VALUES('office-group','Office');INSERT INTO memberships VALUES('u','office-group')"));const store=await BlobStore.open('${root}/storage');const doc=await new DocumentService(db,store).create({userId:'u',groupId:'office-group',parentId:null,title:'Office.docx',format:'docx',localOnly:true},(async function*(){yield Buffer.from('original');})());const browser=(await createSession(db,'u')),office=new OfficeSessions(db),opened=(await office.open(browser.token,doc.documentId));const openings=new OfficeOpenings(db);(await openings.cancel(browser.csrf,'cancelled-via-redis'));assert.equal((await db.prepare('SELECT state FROM office_openings WHERE browser_session_hash=? AND open_id=?').get(tokenHash(browser.token),'cancelled-via-redis')).state,'cancelled');(await openings.close());assert.ok((await office.authorize(opened.sessionId,opened.token)));if(process.env.YOURWIKI_TEST_DEDICATED_REDIS==='1'){await control.sendCommand(['CLIENT','PAUSE','10000','ALL']);await assert.rejects(async()=>(await office.authorize(opened.sessionId,opened.token)),/Session store unavailable/);await control.sendCommand(['CLIENT','UNPAUSE']);assert.ok((await office.authorize(opened.sessionId,opened.token)));}await control.del('yourwiki:session:'+process.env.YOURWIKI_SESSION_NAMESPACE+':'+tokenHash(browser.token));await assert.rejects(async()=>(await office.authorize(opened.sessionId,opened.token)),error=>error.code==='INVALID_OFFICE_TOKEN');assert.ok((await db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(tokenHash(browser.token))));const cleanup=new OfficeOpenings(db);(await cleanup.cleanup());(await cleanup.close());assert.equal((await db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(tokenHash(browser.token))),undefined);await control.quit();`);
  const outage=run(`console.log((await createSession(db,'u')).token);`);
  assert.throws(()=>run(`assert.fail('Unreachable session backend must reject startup');`,{YOURWIKI_SESSION_URL:'redis://127.0.0.1:1'}),/Session store unavailable/);
  run(`assert.ok((await authenticateSession(db,'${outage}')));`);
 }finally{await rm(root,{recursive:true,force:true});}
});
