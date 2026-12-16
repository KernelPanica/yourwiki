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
  const run=(source:string,override:Record<string,string>={})=>execFileSync(process.execPath,['--input-type=module','-e',`import {openDatabase,transaction} from '${root}/src/database.ts';import {createSession,authenticateSession,authenticateCsrfProof,revokeSession,tokenHash} from '${root}/src/auth/sessions.ts';import assert from 'node:assert/strict';const db=openDatabase('${database}');try{${source}}finally{db.close();}`],{env:{...env,...override},encoding:'utf8',stdio:'pipe',timeout:30000}).trim();
  const token=run(`db.exec("INSERT INTO users(id,username,display_name,password_hash) VALUES('u','u','U','!')");const s=createSession(db,'u');assert.ok(authenticateSession(db,s.token));assert.ok(authenticateCsrfProof(db,s.csrf));assert.equal(db.prepare('SELECT csrf_hash FROM sessions WHERE token_hash=?').get(tokenHash(s.token)).csrf_hash,'!redis');console.log(s.token);`);
  run(`assert.ok(authenticateSession(db,'${token}'));`);
  const integrated=source=>execFileSync(process.execPath,['--input-type=module','-e',`import {openDatabase} from '${base}src/database.ts';import {createSession,authenticateSession} from '${base}src/auth/sessions.ts';import assert from 'node:assert/strict';const db=openDatabase('${database}');try{${source}}finally{db.close();}`],{env:{...process.env,YOURWIKI_DATABASE_TYPE:'integrated',YOURWIKI_SESSION_TYPE:'integrated',YOURWIKI_SESSION_URL:'',YOURWIKI_SESSION_URL_FILE:''},encoding:'utf8',stdio:'pipe'}).trim();
  integrated(`assert.equal(authenticateSession(db,'${token}'),null);`);
  const legacy=integrated(`console.log(createSession(db,'u').token);`);
  run(`assert.equal(authenticateSession(db,'${legacy}'),null);`);

  run(`assert.equal(authenticateSession(db,'${token}'),null);`,{YOURWIKI_SESSION_NAMESPACE:'other-'+process.pid});
  run(`revokeSession(db,'${token}');assert.equal(authenticateSession(db,'${token}'),null);`);
  run(`assert.equal(authenticateSession(db,'${token}'),null);`);
  const short=run(`console.log(createSession(db,'u',Date.now(),600).token);`);
  await new Promise(resolve=>setTimeout(resolve,750));
  run(`assert.equal(authenticateSession(db,'${short}'),null);`);
  const active=run(`console.log(createSession(db,'u').token);`);
  run(`transaction(db,()=>db.prepare('DELETE FROM sessions WHERE token_hash=?').run(tokenHash('${active}')));`);
  run(`assert.equal(authenticateSession(db,'${active}'),null);`);
  const invalidated=run(`console.log(createSession(db,'u').token);`);
  run(`db.prepare('UPDATE users SET active=0 WHERE id=?').run('u');assert.equal(authenticateSession(db,'${invalidated}'),null);db.prepare('UPDATE users SET active=1 WHERE id=?').run('u');`);
  run(`const {BlobStore}=await import('${root}/src/storage/blobs.ts');const {DocumentService}=await import('${root}/src/documents.ts');const {OfficeSessions}=await import('${root}/src/office/sessions.ts');const {OfficeOpenings}=await import('${root}/src/office/openings.ts');const {createClient}=await import('${root}/node_modules/@redis/client/dist/index.js');const control=createClient({url:process.env.YOURWIKI_SESSION_URL});control.on('error',()=>{});await control.connect();db.exec("INSERT INTO groups(id,name) VALUES('office-group','Office');INSERT INTO memberships VALUES('u','office-group')");const store=await BlobStore.open('${root}/storage');const doc=await new DocumentService(db,store).create({userId:'u',groupId:'office-group',parentId:null,title:'Office.docx',format:'docx',localOnly:true},(async function*(){yield Buffer.from('original');})());const browser=createSession(db,'u'),office=new OfficeSessions(db),opened=office.open(browser.token,doc.documentId);const openings=new OfficeOpenings(db);openings.cancel(browser.csrf,'cancelled-via-redis');assert.equal(db.prepare('SELECT state FROM office_openings WHERE browser_session_hash=? AND open_id=?').get(tokenHash(browser.token),'cancelled-via-redis').state,'cancelled');openings.close();assert.ok(office.authorize(opened.sessionId,opened.token));await control.sendCommand(['CLIENT','PAUSE','10000','ALL']);assert.throws(()=>office.authorize(opened.sessionId,opened.token),/Session store unavailable/);await control.sendCommand(['CLIENT','UNPAUSE']);assert.ok(office.authorize(opened.sessionId,opened.token));await control.del('yourwiki:session:'+process.env.YOURWIKI_SESSION_NAMESPACE+':'+tokenHash(browser.token));assert.throws(()=>office.authorize(opened.sessionId,opened.token),error=>error.code==='INVALID_OFFICE_TOKEN');assert.ok(db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(tokenHash(browser.token)));const cleanup=new OfficeOpenings(db);cleanup.cleanup();cleanup.close();assert.equal(db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(tokenHash(browser.token)),undefined);await control.quit();`);
  const outage=run(`console.log(createSession(db,'u').token);`);
  assert.throws(()=>run(`assert.fail('Unreachable session backend must reject startup');`,{YOURWIKI_SESSION_URL:'redis://127.0.0.1:1'}),/Session store unavailable/);
  run(`assert.ok(authenticateSession(db,'${outage}'));`);
 }finally{await rm(root,{recursive:true,force:true});}
});
