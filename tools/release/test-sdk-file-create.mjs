import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {build} from 'esbuild';
import {chromium} from '../../../YourSpace/node_modules/playwright/index.mjs';

const temporary=await mkdtemp(join(tmpdir(),'wiki-sdk-create-'));
let browser;
const root=resolve(import.meta.dirname,'../../apps/web');
const server=createServer(async(request,response)=>{
 if(request.url==='/app.js'){response.setHeader('content-type','text/javascript');response.end(await readFile(join(temporary,'app.js')));return;}
 if(request.url==='/app.css'){response.setHeader('content-type','text/css');response.end(await readFile(join(temporary,'app.css')));return;}
 response.setHeader('content-type','text/html');response.end('<html lang="en"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>');
});
try{
 await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import FileCreate from './src/content-parity/FileCreate';import Files from './src/administration/Files';import {blockSession} from './src/session-fence';window.blockSession=blockSession;import '@yourworkspace/ui/styles.css';import './src/enterprise.css';import './src/layout-spacing.css';window.created=0;window.lost=0;window.addEventListener('yourwiki:navigate',event=>window.opened=event.detail);createRoot(document.getElementById('root')).render(location.pathname==='/folder'?<Files csrf="csrf" groups={[{id:'editors',name:'Editors'}]} admin={false} onSessionLost={()=>window.lost++}/>:<FileCreate csrf="csrf" parentId={null} groupId="editors" onCreated={()=>window.created++} onSessionLost={()=>window.lost++}/>);`,resolveDir:root,loader:'tsx'},bundle:true,loader:{'.woff2':'dataurl','.ttf':'dataurl'},jsx:'automatic',platform:'browser',define:{'process.env.NODE_ENV':'"production"'},outfile:join(temporary,'app.js')});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[],requests=[],folders=[];
 page.on('pageerror',error=>{errors.push(error.message);console.error(error.message);});
 let release;
 await page.route('**/api/**',async route=>{
  const request=route.request();const path=new URL(request.url()).pathname;
  if(path==='/api/library')return route.fulfill({json:{items:[],truncated:false,breadcrumbs:[],canCreate:true}});
  if(path==='/api/folders'){folders.push(request.postDataJSON());if(folders.length===1)return route.fulfill({status:403,json:{code:'ACCESS_DENIED'}});await new Promise(resolve=>release=resolve);return route.fulfill({json:{id:'folder-one'}});}
  if(request.method()==='POST'){
   requests.push({url:new URL(request.url()).pathname,body:request.postDataJSON(),csrf:request.headers()['x-csrf-token']});
   if(requests.length===1)return route.fulfill({status:403,json:{code:'ACCESS_DENIED'}});
   await new Promise(resolve=>release=resolve);
   return route.fulfill({json:{documentId:'file/one'}});
  }
  assert.match(new URL(request.url()).pathname,/\/api\/documents\/file%2Fone\/processing/);
  return route.fulfill({json:{state:'ready',errorCode:null}});
 });
 await page.goto('http://127.0.0.1:'+server.address().port);
 await page.locator('summary').click();
 const form=page.getByRole('form',{name:'Create file'}),submit=form.getByRole('button',{name:'Create and open'});
 assert.equal(await submit.isDisabled(),true);
 await form.getByLabel('Name',{exact:true}).fill('  Quarterly Plan  ');
 const picker=form.getByRole('combobox',{name:'Type'});
 await picker.focus();await picker.press('ArrowDown');await picker.press('ArrowDown');await picker.press('Enter');
 assert.match(await picker.innerText(),/Word/);
 await submit.click();
 await page.getByRole('alert').waitFor();
 assert.match(await page.getByRole('alert').innerText(),/Access denied/);
 assert.equal(await form.getByLabel('Name',{exact:true}).inputValue(),'  Quarterly Plan  ');
 assert.match(await picker.innerText(),/Word/);
 await submit.click();
 await page.waitForFunction(()=>document.querySelector('form')?.getAttribute('aria-busy')==='true');
 assert.equal(await form.getByLabel('Name',{exact:true}).isDisabled(),true);
 assert.equal(await picker.isDisabled(),true);
 assert.equal(await form.getByRole('button',{name:'Creating…'}).isDisabled(),true);
 assert.equal(requests.length,2);release();
 await page.waitForFunction(()=>window.opened==='/documents/file%2Fone');
 assert.deepEqual(requests[0],{url:'/api/office/documents',body:{title:'Quarterly Plan.docx',parentId:null,groupId:'editors',format:'docx'},csrf:'csrf'});
 assert.deepEqual(requests[1],requests[0]);
 assert.equal(await page.evaluate(()=>window.created),1);assert.equal(await page.evaluate(()=>window.lost),0);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.goto('http://127.0.0.1:'+server.address().port+'/folder');
 await page.getByRole('button',{name:'New folder',exact:true}).click();
 const folderForm=page.getByRole('form',{name:'New folder'});
 assert.equal(await folderForm.getByRole('button',{name:'Create folder',exact:true}).isDisabled(),true);
 await folderForm.getByLabel('Folder name').fill('  Plans  ');
 await folderForm.evaluate(form=>{form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
 await page.getByRole('alert').waitFor();assert.equal(await folderForm.getByLabel('Folder name').inputValue(),'  Plans  ');
 await folderForm.evaluate(form=>{form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
 await page.waitForFunction(()=>document.querySelector('.folder-create-form')?.getAttribute('aria-busy')==='true');
 assert.equal(await folderForm.getByLabel('Folder name').isDisabled(),true);assert.equal(await folderForm.getByRole('button',{name:'Cancel',exact:true}).isDisabled(),true);release();
 await page.getByText('Folder created.',{exact:true}).waitFor();assert.equal(await folderForm.count(),0);
 assert.deepEqual(folders,[{name:'Plans',parentId:null,groupId:'editors'},{name:'Plans',parentId:null,groupId:'editors'}]);
 await page.getByRole('button',{name:'New folder',exact:true}).click();await page.getByLabel('Folder name').press('Escape');assert.equal(await folderForm.count(),0);
 await page.waitForFunction(()=>document.activeElement?.textContent?.includes('New folder'));
 await page.getByRole('button',{name:'New folder',exact:true}).click();await page.getByLabel('Folder name').fill('Session expired');await page.evaluate(()=>window.blockSession());
 await folderForm.getByRole('button',{name:'Create folder',exact:true}).click();await page.getByRole('alert').waitFor();
 assert.equal(folders.length,2);assert.equal(await page.evaluate(()=>window.lost),1);
 assert.deepEqual(errors,[]);
 console.log('Wiki SDK file/folder create: keyboard picker, API payloads, retry drafts, pending, Escape, preview navigation and mobile fit passed');
}finally{
 await browser?.close();await new Promise(resolve=>server.close(resolve));await rm(temporary,{recursive:true,force:true});
}
