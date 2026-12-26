import WikiNavigation from './WikiNavigation.tsx';
import {createPortal} from 'react-dom';
import {avatarInitials} from '@yourworkspace/core';
import favicon from './assets/favicon.svg';
import terminalLogo from './assets/terminal-logo.png';
import {applyPreferences,type Preferences} from './preferences.ts';
import {useEffect,useMemo,useRef,useState} from 'react';
import type {Account} from './api.ts';
import {api} from './api.ts';
import {onSessionBlocked} from './session-fence.ts';
import {bindShellMenu,renderAvatar,renderProfileMenu} from '@yourworkspace/shell-ui';
import '@yourworkspace/shell-ui/styles.css';
import UiIcon,{type IconName} from './UiIcon.tsx';
function follow(event:React.MouseEvent<HTMLAnchorElement>){if(!event.defaultPrevented&&event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey){event.preventDefault();window.dispatchEvent(new CustomEvent('yourwiki:navigate',{detail:event.currentTarget.getAttribute('href')}));}}
export default function SiteHeader({account,path,paused,onSignOut}:{account:Account;path:string;paused:boolean;onSignOut:()=>void}){
 const ru=document.documentElement.lang==='ru';
 const [mobile,setMobile]=useState(()=>matchMedia('(max-width:760px)').matches);
 const [navOpen,setNavOpen]=useState(false);
 const [compact,setCompact]=useState(()=>{
  try{return localStorage.getItem('yourwiki.layout.navigation')==='compact';}catch{return false;}
 });
 const collapsed=!mobile&&compact;
 const toggleLabel=collapsed?(ru?'Развернуть боковую панель':'Expand navigation'):(ru?'Свернуть боковую панель':'Collapse navigation');
 function toggleSidebar(){
  setCompact(!compact);
  try{localStorage.setItem('yourwiki.layout.navigation',compact?'expanded':'compact');}catch{/* Optional preference. */}
 }
 const [avatar,setAvatar]=useState<string|null>(null);
 const header=useRef<HTMLElement|null>(null),profile=useRef<HTMLDivElement|null>(null),navButton=useRef<HTMLButtonElement|null>(null);
 const nav:(readonly [string,string,IconName])[]=[['/main',ru?'Главная':'Home','dashboard'],['/',ru?'Документы':'Documents','files'],['/recent',ru?'Недавние':'Recent','recent'],...(['giga','simple'].includes(account.user.adminRole)?[['/settings',ru?'Настройки':'Settings','settings'] as const]:[])];
 const profileMarkup=useMemo(()=>renderProfileMenu({
  id:'account-navigation',label:(ru?'Аккаунт: ':'Account: ')+account.user.displayName,
  menuLabel:ru?'Меню аккаунта':'Account menu',name:account.user.displayName,subtitle:'@'+account.user.username,
  avatarHtml:renderAvatar({name:account.user.displayName,initials:avatarInitials(account.user.displayName,'words'),src:avatar??undefined}),
  items:[{label:ru?'Аккаунт':'Account',href:'/account',icon:'profile'},
   ...(['giga','simple'].includes(account.user.adminRole)?[{label:ru?'Настройки':'Settings',href:'/settings',icon:'settings' as const}]:[]),
   {label:paused?(ru?'Войти':'Sign in'):(ru?'Выйти':'Sign out'),action:'logout',icon:'logout'}],
 }),[account.user.displayName,account.user.username,account.user.adminRole,avatar,paused,ru]);
 useEffect(()=>{const media=matchMedia('(max-width:760px)'),update=()=>{setMobile(media.matches);setNavOpen(false);};media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[]);
 useEffect(()=>{setNavOpen(false);const details=profile.current?.querySelector<HTMLDetailsElement>('details');if(details)details.open=false;},[path]);
 useEffect(()=>{const controller=new AbortController();void api<Preferences>('/api/account/preferences',{signal:controller.signal}).then(p=>{if(!controller.signal.aborted){setAvatar(p.avatar);applyPreferences(p);}}).catch(()=>{});const preferences=(event:Event)=>{const value=(event as CustomEvent<{avatar?:unknown}>).detail?.avatar;setAvatar(typeof value==='string'&&/^data:image\/(png|jpeg|webp);base64,/.test(value)?value:null);},block=onSessionBlocked(()=>{controller.abort();setAvatar(null);setNavOpen(false);const details=profile.current?.querySelector<HTMLDetailsElement>('details');if(details)details.open=false;});window.addEventListener('yourwiki:preferences',preferences);return()=>{controller.abort();block();window.removeEventListener('yourwiki:preferences',preferences);};},[account.user.id,account.csrf]);
 useEffect(()=>{const details=profile.current?.querySelector<HTMLDetailsElement>('details');if(!details)return;const opened=()=>{if(details.open)setNavOpen(false);};details.addEventListener('toggle',opened);const dispose=bindShellMenu(details,{hover:true});return()=>{dispose();details.removeEventListener('toggle',opened);};},[profileMarkup]);
 useEffect(()=>{if(!navOpen)return;const close=(e:PointerEvent)=>{if(!header.current?.contains(e.target as Node)&&!navButton.current?.contains(e.target as Node))setNavOpen(false);},escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){setNavOpen(false);navButton.current?.focus();}};document.addEventListener('pointerdown',close);document.addEventListener('keydown',escape);return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',escape);};},[navOpen]);
 useEffect(()=>{const key=(event:KeyboardEvent)=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'){event.preventDefault();document.querySelector<HTMLInputElement>('.wiki-header-search input')?.focus();}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[]);
 useEffect(()=>{const close=(event:Event)=>{for(const menu of document.querySelectorAll<HTMLDetailsElement>('.wiki-row-menu[open],.wiki-create-options[open]')){if(event instanceof KeyboardEvent&&event.key!=='Escape')continue;if(event instanceof PointerEvent&&menu.contains(event.target as Node))continue;menu.open=false;if(event instanceof KeyboardEvent)menu.querySelector<HTMLElement>('summary')?.focus();}};document.addEventListener('pointerdown',close);document.addEventListener('keydown',close);return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',close);};},[]);
 useEffect(() => {
   const select = (event: MouseEvent) => {
     const target = event.target instanceof Element ? event.target : null;
     const action = target?.closest('button,a[href],input[type="file"]');
     const menu = action?.closest<HTMLDetailsElement>('.wiki-row-menu[open],.wiki-create-options[open]');
     if (!menu || action?.closest('summary')) return;
     menu.open = false;
     menu.querySelector<HTMLElement>('summary')?.focus({preventScroll:true});
   };
   document.addEventListener('click', select, true);
   return () => document.removeEventListener('click', select, true);
 }, []);
 const accountSlot=document.querySelector<HTMLElement>('.appbar > [data-slot="appbar-end"]');
 const accountMenu=<div className="header-account" ref={profile} onClick={event=>{
   const target=event.target as Element;
   if(target.closest('[data-shell-action="logout"]')){const details=profile.current?.querySelector<HTMLDetailsElement>('details');if(details)details.open=false;onSignOut();return;}
   const link=target.closest<HTMLAnchorElement>('a[href]');
   if(!link||event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
   event.preventDefault();window.dispatchEvent(new CustomEvent('yourwiki:navigate',{detail:link.getAttribute('href')}));
  }} dangerouslySetInnerHTML={{__html:profileMarkup}}/>;
 return <header className="site-header" data-nav-open={navOpen} data-nav-collapsed={collapsed} ref={header}>
  <a href="/" className="brand" aria-label="YourWiki" onClick={follow}><span className="brand-symbol" aria-hidden="true"><img src={favicon} alt="" width="36" height="36"/></span><span className="brand-name">Yourwiki</span><span className="brand-dot">·</span><img className="terminal-brand" src={terminalLogo} alt="" width="152" height="42"/></a>
  {createPortal(<button type="button" className="icon-button mobile-nav-trigger" ref={navButton} aria-label={navOpen?(ru?'Закрыть навигацию':'Close navigation'):(ru?'Открыть навигацию':'Open navigation')} aria-expanded={navOpen} aria-controls="site-navigation" onClick={()=>{setNavOpen(v=>!v);const details=profile.current?.querySelector<HTMLDetailsElement>('details');if(details)details.open=false;}}><UiIcon name={navOpen?'close':'menu'}/></button>,document.querySelector('.appbar')??document.body)}
  <nav id="site-navigation" aria-label="YourWiki" hidden={mobile&&!navOpen}>
   <div className="wiki-workspace-links">
    <div className="wiki-sections-heading">
     {!collapsed&&<span>{ru?'Разделы':'Workspace'}</span>}
     {!mobile&&<button type="button" className="icon-button wiki-nav-toggle" aria-label={toggleLabel} title={toggleLabel}
      aria-expanded={!collapsed} aria-controls="wiki-navigation-content" onClick={toggleSidebar}>
      <UiIcon name="panel"/>
     </button>}
    </div>
    {nav.map(([href,label,icon])=><a key={href} href={href} onClick={follow} aria-label={label} title={collapsed?label:undefined}
     aria-current={(path===href||href==='/'&&/^\/(documents|folders)\//.test(path))?'page':undefined}>
     <UiIcon name={icon}/>{!collapsed&&<span>{label}</span>}
    </a>)}
   </div>
   <div id="wiki-navigation-content" hidden={collapsed}>
    <WikiNavigation userId={account.user.id} path={path} onNavigate={()=>setNavOpen(false)}/>
   </div>
  </nav>
  {createPortal(<label className="wiki-header-search"><UiIcon name="search"/><input type="search" aria-label={ru?'Поиск по документам':'Search documents'} placeholder={ru?'Поиск по документам':'Search documents'} onChange={event=>{if(path!=='/')window.dispatchEvent(new CustomEvent('yourwiki:navigate',{detail:'/'}));window.dispatchEvent(new CustomEvent('yourwiki:search',{detail:event.target.value}));}}/><kbd>Ctrl K</kbd></label>,document.querySelector('.appbar')??document.body)}
  {accountSlot ? createPortal(accountMenu,accountSlot) : accountMenu}
 </header>;
}
