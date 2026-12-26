import {readFilePanel,saveFilePanel} from './workspace-preferences.ts';
import {useEffect,useRef,useState,type ReactNode,type RefObject,type CSSProperties} from 'react';
import ContributorProfile from './ContributorProfile.tsx';
import {api,ApiError} from './api.ts';
import {onSessionBlocked} from './session-fence.ts';
import {subscribeChanges} from './live-updates.ts';
import {Reviews,Attachments,Summary,MigrationRecovery} from './content-parity/ContentParityPanel.tsx';
import './workspace-layout.css';
type Context={historyEnabled:boolean;aiSummaryAvailable:boolean;editors:{id:string;name:string;username?:string;avatar?:string|null;lastEditedAt?:number}[]};
type Props={open:boolean;onClose:()=>void;documentId:string;csrf:string;write:boolean;canExport:boolean;onDocumentChanged:()=>void;onSessionLost:()=>void;historyOpen:boolean;historyButton:RefObject<HTMLButtonElement|null>;onHistory:()=>void;history:ReactNode;editors:ReactNode};
function Section({title,children}:{title:string;children:ReactNode}){const [visited,setVisited]=useState(false);return <details onToggle={e=>{if(e.currentTarget.open)setVisited(true);}}><summary>{title}</summary>{visited&&<div className="sidebar-section-content">{children}</div>}</details>;}
export default function DocumentSidebar(props:Props){
 const ru=document.documentElement.lang==='ru',[context,setContext]=useState<Context|null>(null),[unavailable,setUnavailable]=useState(false),[width,setWidth]=useState(()=>readFilePanel().width),drag=useRef<{id:number;x:number;width:number}|null>(null),close=useRef(props.onClose);close.current=props.onClose;
 useEffect(()=>{if(!props.open)return;const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'&&matchMedia('(max-width:850px)').matches){close.current();document.querySelector<HTMLButtonElement>('.file-panel-trigger')?.focus();}};document.addEventListener('keydown',escape);return()=>document.removeEventListener('keydown',escape);},[props.open]);
 function resize(next:number,persist=true){const value=Math.max(280,Math.min(400,Math.round(next)));setWidth(value);if(persist)saveFilePanel({width:value});}

 useEffect(()=>{const controller=new AbortController();let busy=false;async function load(){if(busy||controller.signal.aborted)return;busy=true;try{const value=await api<Context>('/api/documents/'+encodeURIComponent(props.documentId)+'/sidebar',{signal:controller.signal});if(!controller.signal.aborted){setContext(value);setUnavailable(false);}}catch(e){if(!controller.signal.aborted){setContext(null);setUnavailable(true);if(e instanceof ApiError&&e.code==='SESSION_REQUIRED')props.onSessionLost();}}finally{busy=false;}}void load();const timer=setInterval(()=>{if(document.visibilityState==='visible')void load();},10000),changes=subscribeChanges(e=>{if(e.type==='all'||e.documentIds.includes(props.documentId))void load();}),block=onSessionBlocked(()=>{controller.abort();setContext(null);setUnavailable(true);});return()=>{controller.abort();clearInterval(timer);changes();block();};},[props.documentId,props.csrf]);
 return <>
  {props.open&&<div className="file-panel-resize" role="separator" tabIndex={0} aria-controls="file-sidebar"
   aria-label={ru?'Ширина панели файла':'File sidebar width'} aria-orientation="vertical"
   aria-valuemin={280} aria-valuemax={400} aria-valuenow={width} aria-valuetext={width+' px'}
   onKeyDown={event=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    resize(event.key==='Home'?280:event.key==='End'?400:width+(event.key==='ArrowLeft'?8:-8));
   }}
   onPointerDown={event=>{
    if(event.button!==0||!event.isPrimary||drag.current)return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current={id:event.pointerId,x:event.clientX,width};
   }}
   onPointerMove={event=>{
    const start=drag.current;
    if(start?.id===event.pointerId)resize(start.width+start.x-event.clientX,false);
   }}
   onPointerUp={event=>{
    const start=drag.current;
    if(start?.id!==event.pointerId)return;
    drag.current=null;
    resize(start.width+start.x-event.clientX);
   }}
   onLostPointerCapture={event=>{
    const start=drag.current;
    if(start?.id===event.pointerId){drag.current=null;resize(start.width,false);}
   }}
  />}
  <aside id="file-sidebar" hidden={!props.open} style={{'--file-panel-width':width+'px'} as CSSProperties} className="document-sidebar" aria-label={ru?'Панель файла':'File sidebar'}><header className="file-panel-heading"><h2>{ru?'Боковая панель':'Sidebar'}</h2></header>
 {unavailable&&<p role="status">{ru?'Панель файла временно недоступна.':'File sidebar is temporarily unavailable.'}</p>}<Section title={ru?'Комментарии':'Comments'}><Reviews {...props}/></Section><Section title={(ru?'Участники':'Contributors')+(context?.editors.length?' · '+context.editors.length:'')}>{context?.editors.length?<ul className="file-contributors" aria-label={ru?'Авторы изменений':'Contributors'}>{context.editors.map(user=><li key={user.id}><ContributorProfile user={user} ru={ru}/></li>)}</ul>:<p className="muted">{ru?'Пока нет участников.':'No contributors yet.'}</p>}</Section>{context?.historyEnabled&&<button ref={props.historyButton} type="button" className="sidebar-history-toggle" aria-expanded={props.historyOpen} onClick={props.onHistory}>{ru?'Версии':'Versions'}</button>}<div hidden={!context?.historyEnabled||!props.historyOpen}>{props.history}</div>{context?.aiSummaryAvailable&&<Section title="AI Summary"><Summary {...props}/></Section>}<Section title={ru?'Вложения':'Attachments'}><Attachments {...props}/></Section><Section title={ru?'Восстановление изменений':'Recover changes'}><MigrationRecovery {...props}/></Section></aside></>;
}

