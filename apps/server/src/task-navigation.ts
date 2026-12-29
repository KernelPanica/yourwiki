import type {SiteProduct} from './site-products.ts';
export type TaskNavigationSettings={YOURWIKI_PREVIOUS_TASK_ORIGIN?:string;YOURWIKI_CURRENT_TASK_ORIGIN?:string};
function origin(value:string|undefined){
 if(!value)return '';
 try{const u=new URL(value);return !u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/'&&(u.protocol==='https:'||u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname))?u.origin:'';}catch{return '';}
}
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
/** Only an explicitly configured previous origin authorizes a migration. The catalog supplies the current destination. */
export function taskNavigationMeta(products:SiteProduct[],settings:TaskNavigationSettings){
 const current=origin(settings.YOURWIKI_CURRENT_TASK_ORIGIN)||origin(products.find(p=>p.id==='yourtask')?.url);
 const previous=origin(settings.YOURWIKI_PREVIOUS_TASK_ORIGIN);
 return '<meta name="yourwiki-current-task-origin" content="'+escape(current)+'">'+(settings.YOURWIKI_PREVIOUS_TASK_ORIGIN===undefined?'':'<meta name="yourwiki-previous-task-origin" content="'+escape(previous)+'">');
}
