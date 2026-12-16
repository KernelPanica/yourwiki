import assert from 'node:assert/strict';
import {chromium,expect} from '../../../YourSpace/node_modules/@playwright/test/index.mjs';
import {build} from '../../apps/web/node_modules/esbuild/lib/main.js';
import {fileURLToPath} from 'node:url';

const web=fileURLToPath(new URL('../../apps/web/',import.meta.url));
const {outputFiles}=await build({
  stdin:{contents:`
    import {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import PurgeConfirmation from './src/administration/PurgeConfirmation';
    function Example(){
      const [open,setOpen]=useState(false);
      return <><button onClick={()=>setOpen(true)}>Open purge</button>
        {open&&<PurgeConfirmation name="Quarterly plan" pending={false} error={null}
          onCancel={()=>setOpen(false)} onConfirm={async name=>{
            const response=await fetch('/purge',{method:'POST',body:name});
            if(!response.ok)throw Error('Retry');
            setOpen(false);
          }}/>}</>;
    }
    createRoot(document.getElementById('root')).render(<Example/>);
  `,resolveDir:web,loader:'tsx'},
  bundle:true,jsx:'automatic',write:false,outfile:'fixture.js',
});
const script=outputFiles.find(file=>file.path.endsWith('.js')).text;
const styles=outputFiles.find(file=>file.path.endsWith('.css')).text;
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium'});
try {
  const page=await browser.newPage({viewport:{width:390,height:720}});
  const failures=[];
  page.on('pageerror',error=>failures.push(error.message));
  let attempts=0, release;
  await page.route('https://wiki.example.test/**',async route=>{
    const url=new URL(route.request().url());
    switch(url.pathname){
      case '/fixture.js': return route.fulfill({contentType:'text/javascript',body:script});
      case '/purge':
        assert.equal(route.request().postData(),'Quarterly plan');
        if(++attempts===1){
          await new Promise(resolve=>{release=resolve;});
          return route.fulfill({status:503,body:'Retry'});
        }
        return route.fulfill({status:204});
      default:
        return route.fulfill({contentType:'text/html',body:`<html lang="en"><style>${styles}</style><main id="root"></main><script src="/fixture.js"></script>`});
    }
  });
  await page.goto('https://wiki.example.test/');
  const trigger=page.getByRole('button',{name:'Open purge'});
  const dialog=page.getByRole('dialog',{name:'Permanent deletion'});
  await trigger.click();
  const input=dialog.getByRole('textbox',{name:'Object name'}), submit=dialog.getByRole('button',{name:'Purge permanently'});
  await expect(input).toBeFocused();
  assert.equal(await dialog.evaluate(element=>element.getBoundingClientRect().width <= innerWidth),true);
  await expect(submit).toBeDisabled();
  await input.fill('Quarterly plan');
  await dialog.locator('form').evaluate(form=>{form.requestSubmit();form.requestSubmit();});
  await expect.poll(()=>attempts).toBe(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('status')).toBeVisible();
  release();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(input).toHaveValue('Quarterly plan');
  await submit.click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  assert.equal(attempts,2);
  assert.deepEqual(failures,[]);
  console.log('PASS YourWiki permanent-delete dialog at 390px, focus, exact confirmation, pending Escape, duplicate submit, error and retry');
}finally{await browser.close();}
