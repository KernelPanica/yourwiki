import {createContext,useContext,useEffect,useId,useRef,useState,type ReactNode} from 'react';
import {ProviderOperationClient,type OperationEvent,type OperationTimelineAnchor,type OperationTimelineSnapshot} from './provider-operation-client.ts';
import {deliveryLabels} from './provider-delivery-i18n.ts';
import {syncLabels} from './provider-sync-i18n.ts';
import {languageFor,type Language} from './i18n.ts';
import './provider-operation-timeline.css';
const labels={
 en:{title:'Activity since opening',empty:'No operation changes since this panel opened.',connecting:'Connecting to activity…',reconnecting:'Connection interrupted. Catching up from the last received event…',expired:'Activity access expired. Close and reopen this panel to start a new timeline.',blocked:'Activity is no longer available.',delivery:'Source file',sync:'External changes',action:'Action',cleared:'No action is queued.',check:'Check external changes',apply:'Apply incoming version',discard:'Delete incoming copy only',local_only:'The file is local to YourWiki.',idle:'No incoming changes are pending.',scheduled:'External change check scheduled.',checking:'Checking external changes…',applied:'Incoming version applied.'},
 ru:{title:'События с открытия',empty:'С момента открытия панели изменений операций нет.',connecting:'Подключаемся к событиям…',reconnecting:'Связь прервана. Получаем события после последнего принятого…',expired:'Доступ к событиям истёк. Закройте и откройте панель для новой ленты.',blocked:'События больше недоступны.',delivery:'Исходный файл',sync:'Внешние изменения',action:'Действие',cleared:'Нет действия в очереди.',check:'Проверить внешние изменения',apply:'Применить входящую версию',discard:'Удалить только входящую копию',local_only:'Файл хранится локально в YourWiki.',idle:'Входящие изменения не ожидаются.',scheduled:'Проверка внешних изменений запланирована.',checking:'Проверяем внешние изменения…',applied:'Входящая версия применена.'},
 es:{title:'Actividad desde la apertura',empty:'No hubo cambios de operaciones desde que se abrió este panel.',connecting:'Conectando con la actividad…',reconnecting:'Conexión interrumpida. Recuperando desde el último evento recibido…',expired:'El acceso a la actividad caducó. Cierra y vuelve a abrir el panel para iniciar una cronología nueva.',blocked:'La actividad ya no está disponible.',delivery:'Archivo original',sync:'Cambios externos',action:'Acción',cleared:'No hay ninguna acción en cola.',check:'Comprobar cambios externos',apply:'Aplicar versión entrante',discard:'Eliminar solo la copia entrante',local_only:'El archivo se almacena localmente en YourWiki.',idle:'No hay cambios entrantes pendientes.',scheduled:'Comprobación de cambios externos programada.',checking:'Comprobando cambios externos…',applied:'Versión entrante aplicada.'},
};
export function operationEventLabel(entry:OperationEvent,language:Language):string{
 const t=labels[language];
 if(entry.kind==='delivery')return t.delivery+' · '+deliveryLabels[language][entry.status.state];
 if(entry.kind==='sync'){const state=entry.status.state;return t.sync+' · '+(['local_only','idle','scheduled','checking','applied'].includes(state)?t[state as keyof typeof t]:syncLabels[language][state as keyof typeof syncLabels.en]);}
 if(entry.status===null)return t.action+' · '+t.cleared;
 return t[entry.status.action]+' · '+syncLabels[language][entry.status.state];
}
const TimelineContext=createContext<ProviderOperationClient|null>(null);
const empty:OperationTimelineSnapshot={entries:[],phase:'connecting',busy:false,errorCode:null};
export function ProviderOperationTimelineScope({documentId,accountId,csrf,anchor,onSessionLost,children}:{documentId:string;accountId:string;csrf:string;anchor:OperationTimelineAnchor|null;onSessionLost:()=>void;children:ReactNode}){
 const [opened]=useState(()=>({anchor,openedAt:performance.now()})),[holder,setHolder]=useState<{key:string;client:ProviderOperationClient}|null>(null),lost=useRef(onSessionLost);lost.current=onSessionLost;
 const key=accountId+':'+documentId+':'+csrf;
 useEffect(()=>{
  if(!opened.anchor)return;let client:ProviderOperationClient;
  try{client=new ProviderOperationClient({documentId,csrf,anchor:opened.anchor,openedAt:opened.openedAt,onSessionLost:()=>lost.current()});}catch{return;}
  setHolder({key,client});client.start();return()=>client.dispose();
 },[key]);
 return <TimelineContext.Provider value={holder?.key===key?holder.client:null}>{children}</TimelineContext.Provider>;
}
export function useOperationTimelineBlock(blocked:boolean){const client=useContext(TimelineContext);useEffect(()=>{if(blocked)client?.deny();},[client,blocked]);}
export default function ProviderOperationTimeline(){
 const client=useContext(TimelineContext),[holder,setHolder]=useState<{client:ProviderOperationClient;state:OperationTimelineSnapshot}|null>(null),id=useId(),language=languageFor(document.documentElement.lang||navigator.language),t=labels[language];
 useEffect(()=>{if(!client)return;const update=()=>setHolder({client,state:client.snapshot()});update();return client.subscribe(update);},[client]);
 const state=holder?.client===client?holder.state:empty;
 if(!client)return null;
 const message=state.phase==='live'?(state.entries.length?'':t.empty):state.phase==='connecting'?t.connecting:state.phase==='reconnecting'?t.reconnecting:state.phase==='expired'?t.expired:t.blocked;
 return <section className="provider-operation-timeline" aria-labelledby={id}>
  <h3 id={id}>{t.title}</h3>
  {message&&<p role="status" className="muted">{message}</p>}
  <div role="log" aria-label={t.title} aria-live="polite" aria-relevant="additions" aria-busy={state.busy}>
   <ol>{state.entries.map(entry=><li key={entry.cursor} data-operation-cursor={entry.cursor}><time dateTime={new Date(entry.serverTime).toISOString()}>{new Date(entry.serverTime).toLocaleString(language,{dateStyle:'short',timeStyle:'medium'})}</time><span>{operationEventLabel(entry,language)}</span></li>)}</ol>
  </div>
 </section>;
}
