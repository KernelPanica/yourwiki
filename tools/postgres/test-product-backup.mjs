import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import assert from 'node:assert/strict';
// Both URLs must name fresh disposable databases. pg_dump/pg_restore/psql must be on PATH.
const base=new URL('../../apps/server/src/',import.meta.url).href;
const sourceUrl=process.env.YOURWIKI_TEST_POSTGRES_URL,restoreUrl=process.env.YOURWIKI_TEST_RESTORE_URL;
if(!sourceUrl||!restoreUrl||sourceUrl===restoreUrl)throw Error('Two separate empty PostgreSQL test databases are required');
const {bootstrap}=await import(base+'release/workspace.ts');const {createBackup,verifyBackup,restoreBackup}=await import(base+'release/backup.ts');const {openDatabase}=await import(base+'database.ts');const {DocumentService}=await import(base+'documents.ts');const {BlobStore}=await import(base+'storage/blobs.ts');const {createSession,authenticateSession}=await import(base+'auth/sessions.ts');
process.env.YOURWIKI_DATABASE_TYPE='postgres';process.env.YOURWIKI_DATABASE_URL=sourceUrl;delete process.env.YOURWIKI_DATABASE_URL_FILE;
const root=await mkdtemp(join(tmpdir(),'wiki-native-backup-'));
try {
 await bootstrap(join(root,'source'),{username:'admin',displayName:'Admin',publicUrl:'http://localhost:3100'});
 const source=join(root,'source/workspace');let db=(await openDatabase(join(source,'database.sqlite3')));const store=await BlobStore.open(join(source,'storage'));let doc,credentials;
 try {const admin=(await db.prepare("SELECT id FROM users WHERE username='admin'").get()).id,group=(await db.prepare('SELECT id FROM groups').get()).id;doc=await new DocumentService(db,store).create({userId:admin,groupId:group,parentId:null,title:'Native snapshot',format:'md',localOnly:true},(async function*(){yield Buffer.from('# Native backup bytes')})());credentials=await createSession(db,admin);assert.equal((await authenticateSession(db,credentials.token)).userId,admin);}finally{(await db.close());}
 await createBackup(source,join(root,'backup'));assert.equal((await verifyBackup(join(root,'backup'))).database,'postgres');
 process.env.YOURWIKI_DATABASE_URL=restoreUrl;
 await restoreBackup(join(root,'backup'),join(root,'restored'));
 db=(await openDatabase(join(root,'restored/database.sqlite3')));try{assert.equal(await authenticateSession(db,credentials.token),null);const row=(await db.prepare('SELECT digest FROM document_versions WHERE document_id=?').get(doc.documentId));const restored=await BlobStore.open(join(root,'restored/storage'));const chunks=[];for await(const chunk of await restored.read(row.digest))chunks.push(chunk);assert.equal(Buffer.concat(chunks).toString(),'# Native backup bytes');}finally{(await db.close());}
 await createBackup(join(root,'restored'),join(root,'backup-again'));console.log('Native PG init / document+session / backup / offline verify / independent restore / revoked session / rebackup PASS');
}finally{await rm(root,{recursive:true,force:true});}
