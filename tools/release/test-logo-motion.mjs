import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {installLogoMotion} from '../../apps/web/src/site-switcher.ts';
import {siteSwitcher} from '../../apps/server/src/site-switcher.ts';

function fixture(run,{enabled='on',reduced=false,theme='dark'}={}){
 const keys=['document','matchMedia','MutationObserver'];
 const originals=new Map(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 const dataset={animations:enabled,theme},observers=[];
 const media={matches:reduced,addEventListener(_event,fn){this.change=fn;}};
 const page=()=>({plays:[],animate(keyframes,options){
  const animation={keyframes,options,cancelled:0,cancel(){this.cancelled++;},onfinish:null};
  this.plays.push(animation);return animation;
 }});
 const owner=page=>({events:{},querySelector(selector){assert.equal(selector,'svg.appswitch-logo[data-wiki-book] .book-turn');return page;},addEventListener(name,fn){this.events[name]=fn;},contains(){return false;}});
 const triggerPage=page(),currentPage=page(),trigger=owner(triggerPage),current=owner(currentPage);
 // Remote logo images have no trusted inline page. No src access is needed.
 const foreign=owner(null);
 const switcher={querySelector(){return trigger;},querySelectorAll(){return [current,foreign];}};
 const globals={document:{documentElement:{dataset}},matchMedia:()=>media,MutationObserver:class{constructor(fn){observers.push(fn);}observe(){}}};
 for(const [key,value]of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
 try{installLogoMotion(switcher);run({dataset,media,trigger,current,triggerPage,currentPage,foreign,update:()=>observers.forEach(fn=>fn())});}
 finally{for(const key of keys){const descriptor=originals.get(key);if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}}
}

test('hover and keyboard focus cancel the previous timeline and start a fresh single page turn',()=>fixture(({trigger,current,triggerPage,currentPage,foreign})=>{
 assert.equal(triggerPage.plays.length,1);assert.equal(currentPage.plays.length,1);
 const initial=triggerPage.plays[0];
 trigger.events.mouseenter();assert.equal(initial.cancelled,1);assert.equal(triggerPage.plays.length,2);
 const firstHover=triggerPage.plays[1];
 trigger.events.mouseenter();assert.equal(firstHover.cancelled,1);assert.equal(triggerPage.plays.length,3);
 const secondHover=triggerPage.plays[2];assert.notEqual(firstHover,secondHover);
 trigger.events.focusin();assert.equal(secondHover.cancelled,1);assert.equal(triggerPage.plays.length,4);
 const focus=triggerPage.plays[3];assert.equal(focus.options.iterations,1);assert.equal(focus.options.duration,900);
 assert.equal(focus.keyframes[0].offset,0);assert.equal(focus.keyframes.at(-1).opacity,0);
 trigger.events.focusout({relatedTarget:null});assert.equal(focus.cancelled,1);
 current.events.mouseenter();assert.equal(currentPage.plays[0].cancelled,1);
 current.events.mouseleave();assert.equal(currentPage.plays[1].cancelled,1);
 assert.deepEqual(foreign.events,{});
}));

test('turning motion off, choosing TUI, or enabling OS reduced motion immediately cancels active turns',()=>fixture(({dataset,media,trigger,triggerPage,update})=>{
 const initial=triggerPage.plays[0];dataset.animations='off';update();assert.equal(initial.cancelled,1);
 trigger.events.mouseenter();assert.equal(triggerPage.plays.length,1);
 dataset.animations='on';update();assert.equal(triggerPage.plays.length,2);
 const enabled=triggerPage.plays[1];dataset.theme='terminal';update();assert.equal(enabled.cancelled,1);
 trigger.events.focusin();assert.equal(triggerPage.plays.length,2);
 dataset.theme='dark';update();assert.equal(triggerPage.plays.length,3);
 const dark=triggerPage.plays[2];media.matches=true;media.change();assert.equal(dark.cancelled,1);
 trigger.events.mouseenter();assert.equal(triggerPage.plays.length,3);
 media.matches=false;media.change();assert.equal(triggerPage.plays.length,4);
 // Unrelated repeated preference notifications do not restart a turn.
 update();assert.equal(triggerPage.plays.length,4);
}));

test('motion is opt-in and reduced motion wins on initial load',()=>{
 for(const options of [{enabled:'off'},{enabled:''},{reduced:true},{theme:'terminal'}]){
  fixture(({trigger,triggerPage})=>{assert.equal(triggerPage.plays.length,0);trigger.events.mouseenter();assert.equal(triggerPage.plays.length,0);},options);
 }
});

test('a completed turn can replay and an unsupported animation API leaves the logo static',()=>fixture(({trigger,triggerPage})=>{
 const initial=triggerPage.plays[0];initial.onfinish();trigger.events.mouseenter();
 assert.equal(initial.cancelled,0);assert.equal(triggerPage.plays.length,2);
 trigger.events.mouseleave();triggerPage.animate=undefined;
 assert.doesNotThrow(()=>trigger.events.mouseenter());assert.equal(triggerPage.plays.length,2);
}));

test('server uses trusted inline decorative books only for Wiki and preserves remote product images',()=>{
 const product=id=>({id,name:id,url:`https://${id}.test/`,logo:`https://space.test/${id}.svg`,description:{ru:'Описание',en:'Description'}});
 const html=siteSwitcher([product('yourspace'),product('yourwiki')],'https://space.test','en');
 assert.equal((html.match(/data-wiki-book/g)??[]).length,2);
 assert.match(html,/width="28" height="28" aria-hidden="true" focusable="false"/);
 assert.match(html,/width="32" height="32" aria-hidden="true" focusable="false"/);
 assert.match(html,/class="book-turn"[^>]*opacity:0;transform-origin:16px 16px;transform-box:view-box/);
 assert.match(html,/<img class="appswitch-logo" src="https:\/\/space.test\/yourspace.svg"/);
 assert.match(html,/aria-current="true"/);assert.match(html,/— open the list of sites/);
 assert.doesNotMatch(html,/#pages|pages1|<style/);
});

test('external SVG copies retain a static default favicon and reduced-motion opt-in guard',async()=>{
 const web=await readFile(new URL('../../apps/web/src/assets/favicon.svg',import.meta.url),'utf8');
 const server=await readFile(new URL('../../apps/server/src/site-logos/yourwiki.svg',import.meta.url),'utf8');
 assert.equal(web,server);assert.match(web,/svg:target \.book-turn/);assert.match(web,/prefers-reduced-motion: no-preference/);assert.doesNotMatch(web,/infinite/);assert.match(web,/\.book-turn \{ opacity: 0/);
});
