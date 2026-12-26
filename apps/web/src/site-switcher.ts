import {bindProductFavicon,bindShellMenu} from '@yourworkspace/shell-ui';
import {motionEnabled} from './motion.ts';

/** Animate only the trusted inline Wiki book; external product images stay untouched. */
export function installLogoMotion(switcher:HTMLElement){
 const trigger=switcher.querySelector<HTMLElement>('summary');if(!trigger)return;
 const reduced=matchMedia('(prefers-reduced-motion: reduce)');
 const owners=[trigger,...switcher.querySelectorAll<HTMLElement>('.appswitch-item[aria-current]')];
 const logos=owners.flatMap(owner=>{
  const page=owner.querySelector<SVGPathElement>('svg.appswitch-logo[data-wiki-book] .book-turn');
  return page?[{owner,page}]:[];
 });
 const animations=new Map<SVGPathElement,Animation>();
 const allowed=()=>document.documentElement.dataset.theme!=='terminal'&&motionEnabled();
 const stop=(page:SVGPathElement)=>{
  const animation=animations.get(page);
  animations.delete(page);animation?.cancel();
 };
 const play=(page:SVGPathElement)=>{
  // A new Animation gets its own timeline, even after an interrupted hover.
  stop(page);
  if(!allowed()||typeof page.animate!=='function')return;
  const animation=page.animate([
   {opacity:0,transform:'scaleX(1)',offset:0},
   {opacity:1,transform:'scaleX(1)',offset:.12},
   {opacity:1,transform:'scaleX(-0.92)',offset:.6},
   {opacity:0,transform:'scaleX(-1)',offset:.9},
   {opacity:0,transform:'scaleX(-1)',offset:1},
  ],{duration:900,easing:'ease-in-out',iterations:1});
  animations.set(page,animation);
  animation.onfinish=()=>{if(animations.get(page)===animation)animations.delete(page);};
 };
 for(const {owner,page} of logos){
  owner.addEventListener('mouseenter',()=>play(page));
  owner.addEventListener('focusin',()=>play(page));
  owner.addEventListener('mouseleave',()=>stop(page));
  owner.addEventListener('focusout',event=>{if(!owner.contains(event.relatedTarget as Node|null))stop(page);});
 }
 let wasAllowed=false;
 const updateLogoMotion=()=>{
  const enabled=allowed();
  for(const {page} of logos){if(!enabled)stop(page);else if(!wasAllowed)play(page);}
  wasAllowed=enabled;
 };
 new MutationObserver(updateLogoMotion).observe(document.documentElement,{attributes:true,attributeFilter:['data-animations','data-theme']});
 reduced.addEventListener('change',updateLogoMotion);updateLogoMotion();
}

/** Keyboard behavior shared with YourSpace/public/appbar.js; native details works without JS. */
export function installSiteSwitcher(){
 const switcher=document.querySelector<HTMLDetailsElement>('.appswitch');
 const trigger=switcher?.querySelector<HTMLElement>('summary');if(!switcher||!trigger){bindProductFavicon(document,'yourwiki');return;}
 for(const image of switcher.querySelectorAll<HTMLImageElement>('img[data-fallback]')){
  const fallback=()=>{if(image.dataset.fallback){const path=image.dataset.fallback;delete image.dataset.fallback;image.src=path;}};
  image.addEventListener('error',fallback);if(image.complete&&image.naturalWidth===0)fallback();
 }
 installLogoMotion(switcher);
 bindShellMenu(switcher);
 const language=()=>{
  const ru=document.documentElement.lang.toLowerCase().startsWith('ru');
  document.querySelector('.appbar')?.setAttribute('aria-label',ru?'Сайты YourSpace':'YourSpace sites');
  document.querySelectorAll<HTMLElement>('.appbar [data-ru],body>.skip[data-ru]').forEach(node=>{node.textContent=node.dataset[ru?'ru':'en']??'';});
 };
 new MutationObserver(language).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});language();
}
