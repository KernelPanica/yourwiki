import {renderProductSwitcher,renderTopBar} from '@yourworkspace/shell-ui';
import {brandPalette} from '@yourworkspace/tokens/palettes';
import type {SiteProduct} from './site-products.ts';
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const translated=(ru:string,en:string,language:string)=>`data-ru="${escape(ru)}" data-en="${escape(en)}">${escape(language==='ru'?ru:en)}`;
// Trusted local markup: no remote SVG is injected into the document.
const wikiBook=(size:number)=>`<svg class="appswitch-logo" data-wiki-book viewBox="0 0 32 32" width="${size}" height="${size}" aria-hidden="true" focusable="false"><rect width="32" height="32" rx="7" fill="var(--yws-brand-tile,${brandPalette.tile})"/><g stroke="var(--yws-brand-foreground,${brandPalette.foreground})" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 7h6a4 4 0 0 1 4 4v14a5 5 0 0 0-5-4H6z M26 7h-6a4 4 0 0 0-4 4v14a5 5 0 0 1 5-4h5z" fill="none"/><path class="book-turn" d="M26 7h-6a4 4 0 0 0-4 4v14a5 5 0 0 1 5-4h5z" fill="var(--yws-brand-tile,${brandPalette.tile})" style="opacity:0;transform-origin:16px 16px;transform-box:view-box"/></g></svg>`;
export function siteSwitcher(products:SiteProduct[],spaceOrigin:string,language:'ru'|'en'){
 const title=language==='ru'?'Сайты YourSpace':'YourSpace sites';
 const shown=products.some(p=>p.id==='yourwiki')?products:[...products,{id:'yourwiki',name:'YourWiki',url:'/',logo:'',description:{ru:'Документы и файлы',en:'Documents and files'}}];
 const details=renderProductSwitcher({
  currentId:'yourwiki',label:title,
  openLabel:language==='ru'?'— открыть список сайтов':'— open the list of sites',
  currentLabel:language==='ru'?'открыт сейчас':'open now',
  triggerMarkHtml:wikiBook(28),
  translations:{label:{ru:'Сайты YourSpace',en:'YourSpace sites'},openLabel:{ru:'— открыть список сайтов',en:'— open the list of sites'},currentLabel:{ru:'открыт сейчас',en:'open now'}},
  products:shown.map(p=>({id:p.id,name:p.name,href:p.id==='yourwiki'?'/':p.url,logo:p.logo,
   description:p.description[language],descriptionTranslations:p.description,
   fallbackLogo:'/api/products/logos/'+(['yourspace','yourwiki','yourtask','yourdash','yourmail'].includes(p.id)?p.id:'yourspace')+'.svg',
   ...(p.id==='yourwiki'?{markHtml:wikiBook(32)}:{})})),
 });
 return `<a class="skip" href="#content" ${translated('К содержимому','Skip to content',language)}</a>`+renderTopBar({label:title,switcherHtml:details});
}
