import test from 'node:test';
import assert from 'node:assert/strict';
import {applyThemePreference,applyPreferences} from '../../apps/web/src/preferences.ts';

test('adaptive theme follows the device until a user chooses light, dark or terminal',()=>{
 const root={dataset:{} as Record<string,string>};
 let repaint=()=>{};
 const device={matches:false,addEventListener(_:string,fn:()=>void){repaint=fn;}};
 const saved=new Map<string,string>();
 Object.assign(globalThis,{document:{documentElement:root},window:{matchMedia:()=>device,dispatchEvent(){}},
  requestAnimationFrame:()=>1,cancelAnimationFrame(){},localStorage:{setItem:(k:string,v:string)=>saved.set(k,v)}});
 applyThemePreference('auto');
 assert.equal(root.dataset.theme,'light');
 device.matches=true;repaint();assert.equal(root.dataset.theme,'dark');
 applyThemePreference('light');repaint();assert.equal(root.dataset.theme,'light');
 applyPreferences({theme:'terminal',language:'auto',animations:1,avatar:null,revision:1});
 device.matches=false;repaint();assert.equal(root.dataset.theme,'terminal');
 assert.equal(root.dataset.animations,'off');
 assert.equal(JSON.parse(saved.get('yourwiki.preferences')!).theme,'terminal');
 applyThemePreference('auto');assert.equal(root.dataset.theme,'light');
 device.matches=true;repaint();assert.equal(root.dataset.theme,'dark');
});
