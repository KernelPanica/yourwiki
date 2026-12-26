import assert from 'node:assert/strict';
import {chromium,expect} from '../../../YourSpace/node_modules/@playwright/test/index.mjs';
import {build} from '../../apps/web/node_modules/esbuild/lib/main.js';
import {fileURLToPath} from 'node:url';

const web=fileURLToPath(new URL('../../apps/web/',import.meta.url));
const {outputFiles}=await build({
  stdin:{contents:`
    import {createRoot} from 'react-dom/client';
    import OfficeWorkspace from './src/OfficeWorkspace';
    import {blockSession} from './src/session-fence';
    const view={document:{id:'fixture',title:'Office draft',revision:1,capabilities:{write:true,export:true}},manifest:{kind:'document'}};
    createRoot(document.getElementById('root')).render(<>
      <button onClick={blockSession}>Expire session</button>
      <OfficeWorkspace view={view} csrf="fixture" onSessionLost={()=>{}}>Preview</OfficeWorkspace>
    </>);
  `,resolveDir:web,loader:'tsx'},
  bundle:true,jsx:'automatic',write:false,outfile:'fixture.js',
});
const script=outputFiles.find(file=>file.path.endsWith('.js')).text;
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium'});
try {
  const page=await browser.newPage({locale:'en-US',viewport:{width:1024,height:700}});
  const wiki='https://wiki.example.test',office='https://office.example.test';
  await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:wiki});
  let requests=0,opens=0;
  await page.route(office+'/**',route=>{
    opens++;
    return route.fulfill({contentType:'text/html',body:`<textarea aria-label="External draft">Retained frame text</textarea>
      <script>parent.postMessage({MessageId:'App_LoadingStatus',Values:{Status:'Document_Loaded'}},'${wiki}');</script>`});
  });
  await page.route(wiki+'/**',route=>{
    const url=new URL(route.request().url());
    if(url.pathname==='/fixture.js')return route.fulfill({contentType:'text/javascript',body:script});
    if(url.pathname==='/api/documents/fixture/office-opening')return route.fulfill({json:{
      engine:'onlyoffice',sessionId:'fixture',accessToken:'v'.repeat(43),expiresAt:Date.now()+60_000,
      write:true,export:true,baseRevision:1,actionUrl:office+'/open?WOPISrc='+encodeURIComponent(wiki+'/wopi/files/fixture'),
    }});
    if(url.pathname.startsWith('/api/office/')){
      requests++;
      return route.fulfill({json:{sessionId:'fixture',documentId:'fixture',recovery:false,changed:false,expired:false,write:true,export:true,errorCode:null}});
    }
    return route.fulfill({contentType:'text/html',body:'<main id="root"></main><script src="/fixture.js"></script>'});
  });
  await page.goto(wiki+'/');
  await page.locator('.office-workspace[data-loaded=true]').waitFor();
  const frame=page.locator('iframe[title="Office draft"]');
  const draft=page.frameLocator('iframe[title="Office draft"]').getByRole('textbox',{name:'External draft'});
  await draft.fill('Local text retained');
  await page.getByRole('button',{name:'Expire session'}).click();
  await expect(frame).not.toHaveAttribute('inert','');
  await expect(draft).toHaveValue('Local text retained');
  await draft.focus();
  await draft.press('Control+a');
  await draft.press('Control+c');
  assert.equal(await page.evaluate(async ()=>(await navigator.clipboard.readText())),'Local text retained');
  const previousRequests=requests;
  await page.clock.install();
  await page.clock.fastForward(10_000);
  assert.equal(requests,previousRequests);
  assert.equal(opens,1);
  console.log('PASS Wiki session fence retains a selectable cross-origin editor, permits native copy, and stops Wiki Office requests');
} finally{await browser.close();}
