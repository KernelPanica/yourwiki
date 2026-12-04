import {useState} from 'react';
import {Notice,tr,useWorkspace} from './administration/shared.tsx';

type Session={id:string;current:boolean;expiresAt:number};
export default function AccountSessions({csrf,onSessionLost}:{csrf:string;onSessionLost:()=>void}){
 const state=useWorkspace<{items:Session[]}>('/api/account/sessions',onSessionLost),[saved,setSaved]=useState(false);
 async function revoke(id?:string){
  setSaved(false);
  const result=await state.mutate<{signedOut:boolean}>('/api/account/sessions'+(id?'/'+encodeURIComponent(id):''),{},csrf,'DELETE');
  if(!result)return;
  if(result.signedOut){onSessionLost();return;}
  setSaved(true);state.reload();
 }
 return <section className="preferences account-preferences account-sessions" aria-labelledby="account-sessions-title">
  <h2 id="account-sessions-title">{tr('Сессии YourWiki','YourWiki sessions')}</h2>
  <p>{tr('Вход на нескольких устройствах разрешён. Здесь можно завершить сессии YourWiki.','You can stay signed in on multiple devices. Manage your YourWiki sessions here.')}</p>
  <button type="button" disabled={state.pending} onClick={state.reload}>{tr('Обновить список','Refresh list')}</button>
  {!state.value&&!state.error&&<p role="status">{tr('Загрузка…','Loading…')}</p>}
  {state.value&&<><ul className="account-session-list">{state.value.items.map((session,index)=><li key={session.id}>
   <div><strong>{session.current?tr('Текущая сессия','Current session'):tr('Сессия','Session')+' '+(index+1)}</strong><p>{tr('Действует до','Expires')} <time dateTime={new Date(session.expiresAt).toISOString()}>{new Date(session.expiresAt).toLocaleString(document.documentElement.lang)}</time></p></div>
   <button type="button" disabled={state.pending} onClick={()=>void revoke(session.id)} aria-label={(session.current?tr('Завершить текущую сессию','End current session'):tr('Завершить сессию','End session')+' '+(index+1))}>{tr('Завершить','End session')}</button>
  </li>)}</ul><button type="button" disabled={state.pending||!state.value.items.length} onClick={()=>void revoke()}>{tr('Завершить все сессии YourWiki, включая текущую','End all YourWiki sessions, including this one')}</button></>}
  <p role="status">{state.pending?tr('Завершение…','Ending session…'):saved?tr('Сессия завершена','Session ended'):''}</p>
  <Notice error={state.error}/>
 </section>;
}
