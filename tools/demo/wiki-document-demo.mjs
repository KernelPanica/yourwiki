// Local-only, disposable product fixture. No external storage or production access.
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {DocumentService} from '../../apps/server/src/documents.ts';
import {JobQueue} from '../../apps/server/src/jobs.ts';
import {buildApp} from '../../apps/server/src/app.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {sessionCookieHeader} from '../../apps/server/src/auth/routes.ts';
const port=Number(process.env.WIKI_DEMO_PORT??43120);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('Invalid local demo port');
const origin='http://127.0.0.1:'+port;
const directory=await mkdtemp(join(tmpdir(),'wiki-document-demo-'));
const db=(await openDatabase(join(directory,'wiki.sqlite')));
const storage=await BlobStore.open(join(directory,'storage'));
const app=(await buildApp({database:db,storage,publicUrl:origin,webRoot:fileURLToPath(new URL('../../apps/web/dist/',import.meta.url)),siteProducts:{fetch:async()=>Response.json({products:[]})}}));
(await db.exec(`INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('demo-owner','demo-owner','Анна Смирнова','!','member');
INSERT INTO groups(id,name) VALUES('demo-team','Команда продукта'); INSERT INTO memberships VALUES('demo-owner','demo-team');`));
const documents=new DocumentService(db,storage);
const document=await documents.create({localOnly:true,userId:'demo-owner',groupId:'demo-team',parentId:null,title:'Запуск команды.md',format:'md'},(async function*(){yield Buffer.from("# Запуск команды\n\nРабочая инструкция для нового участника команды. Здесь собраны шаги, которые помогут подготовить доступы и начать работу без лишних встреч.\n\n## Перед первым днём\n\n- Проверьте приглашение в YourSpace.\n- Откройте каталог команды и найдите своего наставника.\n- Прочитайте правила работы с документами.\n\n## Доступы и ответственность\n\n| Сервис | Кто помогает | Когда нужен |\n| --- | --- | --- |\n| YourWiki | Наставник | Документы и решения |\n| YourTask | Руководитель | Задачи команды |\n\n> Если доступ закрыт, отправьте администратору постоянную ссылку на документ.\n\n## Первый результат\n\nВыберите небольшую задачу с наставником. Обсудите результат на следующей встрече команды и обновите эту инструкцию, если заметили неточности.\n\n```sh\nnpm run build\n```");})());
const artifact=await storage.put((async function*(){yield Buffer.from('<h1>Запуск команды</h1>');})(),{maxBytes:1024});
const claim=(await new JobQueue(db).claim(Date.now(),30000,'preview.prepare'));
await documents.publish(claim,{schemaVersion:1,documentId:document.documentId,revision:1,sourceDigest:document.blob.digest,converterVersion:'preview-v2',kind:'document',primary:'index.html',artifacts:[{...artifact,name:'index.html',mimeType:'text/html'}]});
// Bootstraps this synthetic local identity only; no cookie copying or real login needed.
app.get('/demo',async(_request,reply)=>{const session=(await createSession(db,'demo-owner',Date.now(),undefined,_request.headers['user-agent']));return (await (await reply.header('set-cookie',sessionCookieHeader(origin,session.token,session.maxAge))).redirect('/documents/'+document.documentId));});
await app.listen({host:'127.0.0.1',port});
console.log('Wiki document demo: '+origin+'/demo');
console.log('Synthetic data lasts until this launcher stops.');
let closing=false;
async function close(){if(closing)return;closing=true;await app.close();(await db.close());await rm(directory,{recursive:true,force:true});process.exit(0);}
process.on('SIGINT',async ()=>void (await close()));process.on('SIGTERM',async ()=>void (await close()));
