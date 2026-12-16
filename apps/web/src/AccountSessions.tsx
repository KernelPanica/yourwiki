import {useEffect,useState} from 'react';
import {Notice,tr,useWorkspace} from './administration/shared.tsx';
import './account-compact.css';

type Session={id:string;current:boolean;deviceLabel:string|null;signedInAt:number|null;expiresAt:number};
export default function AccountSessions({csrf,onSessionLost}:{csrf:string;onSessionLost:()=>void}){
 const state=useWorkspace<{items:Session[]}>('/api/account/sessions',onSessionLost),[saved,setSaved]=useState(false);
 // Returning from another browser/device should not leave a stale list.
 useEffect(()=>{
  if(state.pending)return;
  const refresh=()=>{if(document.visibilityState==='visible')state.reload();};
  window.addEventListener('focus',refresh);
  return ()=>window.removeEventListener('focus',refresh);
 },[state.pending,state.reload]);
 const items=state.value?.items.slice().sort((a,b)=>Number(b.current)-Number(a.current))??[];
 async function revoke(id?:string){
  setSaved(false);
  const result=await state.mutate<{signedOut:boolean}>('/api/account/sessions'+(id?'/'+encodeURIComponent(id):''),{},csrf,'DELETE');
  if(!result)return;
  if(result.signedOut){onSessionLost();return;}
  setSaved(true);state.reload();
 }
 return <section className="preferences account-preferences account-sessions" aria-labelledby="account-sessions-title">
  <header className="account-sessions-heading">
   <h2 id="account-sessions-title">{tr('Сессии YourWiki','YourWiki sessions')}{state.value&&' · '+items.length}</h2>
   <button type="button" disabled={state.pending} onClick={state.reload}>{tr('Обновить список','Refresh list')}</button>
  </header>
  <p className="account-sessions-description">{tr('Каждый браузер или устройство может войти отдельно. Вкладки одного профиля используют общую сессию.','Sign in on multiple devices or browsers. Tabs in the same browser profile share one session.')}</p>
  {!state.value&&!state.error&&<p role="status">{tr('Загрузка…','Loading…')}</p>}
  {state.value&&<><ul className="account-session-list">{items.map((session,index)=><li key={session.id}>
   <div><strong>{session.deviceLabel||tr('Неизвестное устройство','Unknown device')}</strong>
    {session.current&&<p>{tr('Текущая сессия','Current session')}</p>}
    {session.signedInAt!=null&&<p>{tr('Вход','Signed in')} <time dateTime={new Date(session.signedInAt).toISOString()}>{new Date(session.signedInAt).toLocaleString(document.documentElement.lang)}</time></p>}
    <p>{tr('Действует до','Expires')} <time dateTime={new Date(session.expiresAt).toISOString()}>{new Date(session.expiresAt).toLocaleString(document.documentElement.lang)}</time></p></div>
   <button type="button" disabled={state.pending} onClick={()=>void revoke(session.id)} aria-label={(session.current?tr('Завершить текущую сессию','End current session'):tr('Завершить сессию','End session')+' '+(session.deviceLabel??'')+' '+(index+1))}>{tr('Завершить','End session')}</button>
  </li>)}</ul><div className="account-session-actions"><button type="button" disabled={state.pending||!items.some(session=>!session.current)} onClick={()=>void revoke('others')}>{tr('Выйти на других устройствах','Sign out on other devices')}</button><button type="button" disabled={state.pending||!items.length} onClick={()=>void revoke()}>{tr('Завершить все сессии YourWiki, включая текущую','End all YourWiki sessions, including this one')}</button></div></>}
  <p className="account-session-status" role="status">{state.pending?tr('Завершение…','Ending session…'):saved?tr('Сессия завершена','Session ended'):''}</p>
  <Notice error={state.error}/>
 </section>;
}
