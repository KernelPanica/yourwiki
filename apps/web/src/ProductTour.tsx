import {useEffect,useRef} from 'react';
import {api,type Account} from './api.ts';
import {showProductTour,hasPendingTour} from './sdk/shell-ui.js';

export const replayProductTour=()=>window.dispatchEvent(new Event('yourwiki:replay-tour'));
const visits=new Map<string,Promise<{showTour:boolean}>>();
const copy={
 ru:[
 ['Добро пожаловать в YourWiki','Здесь команда хранит знания, документы и схемы. За семь коротких шагов познакомимся с рабочим пространством.'],
 ['Файлы и папки','Откройте «Документы» в верхнем меню. Дерево папок помогает найти материалы команды. «Создать файл» и «Загрузить файл» доступны, если у вас есть права создания.'],
 ['Поиск документов','В разделе «Документы» введите название в строку поиска. Откройте результат, чтобы посмотреть документ; список показывает только доступные вам материалы.'],
 ['Работа с текстом','Откройте Markdown-документ. При наличии прав можно редактировать текст, добавлять заголовки, списки и таблицы. Следите за состоянием сохранения перед выходом.'],
 ['Холст и схемы','Через «Создать файл» создайте Canvas или откройте существующий холст. Добавляйте текстовые карточки и ссылки на документы и сайты, перемещайте блоки и соединяйте их стрелками. Для изменений нужны права редактирования.'],
 ['Поделиться документом','В списке документов нажмите на файл правой кнопкой и скопируйте адрес ссылки. На телефоне удерживайте ссылку. Ссылка сохраняет текущие права доступа. Если коллега не видит файл, попросите администратора настроить права файла или родительской папки.'],
 ['Настройте пространство под себя','В «Мой аккаунт» доступны язык, тема и подсказки. Кнопка «Пройти обзор YourWiki» позволяет вернуться к этому обзору в любой момент.'],
 ],
 en:[
 ['Welcome to YourWiki','Your team keeps knowledge, documents and diagrams here. Explore the workspace in seven short steps.'],
 ['Files and folders','Open Documents in the top navigation. Use the folder tree to find team materials. Create file and Upload file are available when you have permission to create files.'],
 ['Find documents','In Documents, enter a title in the search field. Open a result to view the document. Results include only materials you can access.'],
 ['Work with text','Open a Markdown document. With editing permission, you can update text and add headings, lists and tables. Check the save status before leaving.'],
 ['Canvas and diagrams','Use Create file to create a Canvas, or open an existing canvas. Add text cards and links to documents and websites, move blocks and connect them with arrows. Editing permission is required to make changes.'],
 ['Share a document','Right-click a document link and copy its address. On a phone, press and hold the link. Sharing a link keeps the current access permissions. If a teammate cannot open the file, ask an administrator to adjust permissions on the file or its parent folder.'],
 ['Make it your workspace','Open My account to choose your language, theme and tips. Use Explore YourWiki to replay this overview whenever you need it.'],
 ],
} as const;
const navigate=(path:string)=>window.dispatchEvent(new CustomEvent('yourwiki:navigate',{detail:path}));
const wait=async(selector:string)=>{
 for(let i=0;i<35;i++){const element=document.querySelector<HTMLElement>(selector);if(element?.getClientRects().length)return element;await new Promise(resolve=>setTimeout(resolve,40));}
 return null;
};
export const productTourSteps=(ru:boolean)=>{
 const library=async()=>{const toggle=document.querySelector<HTMLButtonElement>('.mobile-nav-trigger');if(toggle?.getAttribute('aria-expanded')==='true')toggle.click();if(location.pathname!=='/')navigate('/');await wait('.library:not([hidden]) input[type="search"]');};
 let openedByTour=false;
 let releaseBlur:(()=>void)|undefined;
 const closeCreate=()=>{releaseBlur?.();releaseBlur=undefined;if(openedByTour)document.querySelector<HTMLButtonElement>('.file-create-trigger[aria-expanded="true"]')?.click();openedByTour=false;};
 const format=async()=>{await library();const trigger=await wait('.file-create-trigger');if(!trigger)return;if(trigger.getAttribute('aria-expanded')==='false'){trigger.click();openedByTour=true;}const picker=await wait('.file-create [role="combobox"]');if(picker&&!releaseBlur){const retain=(event:Event)=>event.stopImmediatePropagation();picker.addEventListener('focusout',retain,true);releaseBlur=()=>picker.removeEventListener('focusout',retain,true);}if(picker?.getAttribute('aria-expanded')!=='true')picker?.click();};
 const specifications=[
 {target:'#site-navigation a[href="/"]',prepare:async()=>{await library();const nav=document.querySelector<HTMLElement>('#site-navigation');if(nav?.hidden)document.querySelector<HTMLButtonElement>('.mobile-nav-trigger')?.click();}},
 {target:'.file-tree',prepare:library},
 {target:'.library input[type="search"]',prepare:library},
 {target:'.file-create [role="option"]:first-child',prepare:format,cleanup:closeCreate},
 {target:'.file-create [role="option"]:nth-child(5)',prepare:format,cleanup:closeCreate},
 {target:'.file-tree-document',prepare:async()=>{closeCreate();await library();}},
 {target:'.header-account a[href="/account"]',prepare:async()=>{await new Promise(resolve=>setTimeout(resolve,0));const details=document.querySelector<HTMLDetailsElement>('.header-account details');if(details)details.open=true;},cleanup:()=>{const details=document.querySelector<HTMLDetailsElement>('.header-account details');if(details)details.open=false;}},
 ];
 return copy[ru?'ru':'en'].map(([title,text],i)=>({title,text,...specifications[i]}));
};

export function ProductTour({account,paused}:{account:Account;paused:boolean}){
 const language=document.documentElement.lang==='ru'?'ru':'en';
 const cleanup=useRef<(()=>void)|null>(null);
 useEffect(()=>{
  if(paused)return;
  let live=true;
  const headers={'content-type':'application/json','x-csrf-token':account.csrf};
  const resumeKey='yourwiki:product-tour:'+account.user.id;
  function start(){
   const original=location.pathname+location.search+location.hash;
   cleanup.current?.();
   cleanup.current=showProductTour({language,resumeKey,steps:productTourSteps(language==='ru'),onFinish:outcome=>{
    if(location.pathname+location.search+location.hash!==original){history.pushState(null,'',original);window.dispatchEvent(new PopStateEvent('popstate'));}
    void api('/api/account/onboarding/outcome',{method:'POST',headers,body:JSON.stringify({outcome})}).catch(()=>{/* A failed telemetry write must not interrupt work. */});
   }});
  }
  const key=account.user.id+':'+account.csrf;
  let visit=visits.get(key);
  if(!visit){visit=api<{showTour:boolean}>('/api/account/onboarding/visit',{method:'POST',headers,body:'{}'});visits.set(key,visit);}
  void visit.then(result=>{if(live&&(result.showTour||hasPendingTour(resumeKey))){result.showTour=false;start();}}).catch(()=>{visits.delete(key);});
  window.addEventListener('yourwiki:replay-tour',start);
  return()=>{live=false;window.removeEventListener('yourwiki:replay-tour',start);cleanup.current?.();cleanup.current=null;};
 },[account.user.id,account.csrf,paused,language]);
 return null;
}
