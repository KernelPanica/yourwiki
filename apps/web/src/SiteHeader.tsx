import {createPortal} from 'react-dom';
import {avatarInitials} from '@yourworkspace/core';
import favicon from './assets/favicon.svg';
import terminalLogo from './assets/terminal-logo.png';
import {applyPreferences,type Preferences} from './preferences.ts';
import {useEffect,useMemo,useRef,useState} from 'react';
import type {Account} from './api.ts';
import {api} from './api.ts';
import {onSessionBlocked} from './session-fence.ts';
import {bindShellMenu,renderAvatar,renderProfileMenu} from './sdk/shell-ui.js';
import './sdk/shell-ui.css';
import UiIcon,{type IconName} from './UiIcon.tsx';
function follow(event:React.MouseEvent<HTMLAnchorElement>){if(!event.defaultPrevented&&event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey){event.preventDefault();window.dispatchEvent(new CustomEvent('yourwiki:navigate',{detail:event.currentTarget.getAttribute('href')}));}}
export default function SiteHeader({account,path,paused,onSignOut}:{account:Account;path:string;paused:boolean;onSignOut:()=>void}){
 const ru=document.documentElement.lang==='ru';
 const [mobile,setMobile]=useState(()=>matchMedia('(max-width:760px)').matches);
 const [navOpen,setNavOpen]=useState(false);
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
 useEffect(()=>{if(!navOpen)return;const close=(e:PointerEvent)=>{if(!header.current?.contains(e.target as Node))setNavOpen(false);},escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){setNavOpen(false);navButton.current?.focus();}};document.addEventListener('pointerdown',close);document.addEventListener('keydown',escape);return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',escape);};},[navOpen]);
 const accountSlot=document.querySelector<HTMLElement>('.appbar > [data-slot="appbar-end"]');
 const accountMenu=<div className="header-account" ref={profile} onClick={event=>{
   const target=event.target as Element;
   if(target.closest('[data-shell-action="logout"]')){const details=profile.current?.querySelector<HTMLDetailsElement>('details');if(details)details.open=false;onSignOut();return;}
   const link=target.closest<HTMLAnchorElement>('a[href]');
   if(!link||event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
   event.preventDefault();window.dispatchEvent(new CustomEvent('yourwiki:navigate',{detail:link.getAttribute('href')}));
  }} dangerouslySetInnerHTML={{__html:profileMarkup}}/>;
 return <header className="site-header" ref={header}>
  <a href="/" className="brand" aria-label="YourWiki" onClick={follow}><span className="brand-symbol" aria-hidden="true"><img src={favicon} alt="" width="36" height="36"/></span><span className="brand-name">Yourwiki</span><span className="brand-dot">·</span><img className="terminal-brand" src={terminalLogo} alt="" width="152" height="42"/></a>
  <button type="button" className="icon-button mobile-nav-trigger" ref={navButton} aria-label={navOpen?(ru?'Закрыть навигацию':'Close navigation'):(ru?'Открыть навигацию':'Open navigation')} aria-expanded={navOpen} aria-controls="site-navigation" onClick={()=>{setNavOpen(v=>!v);const details=profile.current?.querySelector<HTMLDetailsElement>('details');if(details)details.open=false;}}><UiIcon name={navOpen?'close':'menu'}/></button>
  <nav id="site-navigation" aria-label="Yourwiki" hidden={mobile&&!navOpen}>{nav.map(([href,label,icon])=><a key={href} href={href} onClick={follow} aria-current={(path===href||href==='/'&&/^\/(documents|folders)\//.test(path))?'page':undefined}><UiIcon name={icon}/><span>{label}</span></a>)}</nav>
  {accountSlot ? createPortal(accountMenu,accountSlot) : accountMenu}
 </header>;
}
