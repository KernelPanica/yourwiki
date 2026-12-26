import {createContext,useContext,useEffect,useState,type ReactNode} from 'react';
import UiIcon from './UiIcon.tsx';
export const FileChromeContext=createContext<{trash:ReactNode;settings:ReactNode;external:ReactNode;original:ReactNode;recovery:ReactNode;fileInfoOpen:boolean;openFileInfo:(recovery?:boolean)=>void;sidebarOpen:boolean;toggleSidebar:()=>void;openSidebar:()=>void}|null>(null);
// Host file actions live in the dedicated information dialog.
export function FileActionBar({recovery}:{recovery?:ReactNode}){const c=useContext(FileChromeContext);return !c&&recovery?<div className="file-action-row">{recovery}</div>:null;}
export function FileInfoToggle({fullscreen=false}:{fullscreen?:boolean}){
 const c=useContext(FileChromeContext);if(!c)return null;
 const ru=document.documentElement.lang==='ru',label=ru?'Информация о файле':'File information';
 return <button type="button" className={fullscreen?'icon-button file-info-trigger':'file-info-trigger'} aria-haspopup="dialog" aria-expanded={c.fileInfoOpen} aria-controls="file-information" aria-label={label} title={label} onClick={event=>{const menu=event.currentTarget.closest<HTMLDetailsElement>('.wiki-row-menu');(menu?.querySelector<HTMLElement>('summary')??event.currentTarget).focus({preventScroll:true});c.openFileInfo();}}><UiIcon name="info" size={16}/>{!fullscreen&&<span>{label}</span>}</button>;
}
export function FilePanelToggle({fullscreen=false,onExitFullscreen,inHeader=false}:{fullscreen?:boolean;onExitFullscreen?:()=>void;inHeader?:boolean}){const c=useContext(FileChromeContext);if(!c||(!inHeader&&!fullscreen))return null;const ru=document.documentElement.lang==='ru',open=c.sidebarOpen&&!fullscreen,label=open?(ru?'Скрыть панель файла':'Hide file sidebar'):(ru?'Показать панель файла':'Show file sidebar');return <button type="button" className={inHeader?"file-panel-trigger":"icon-button file-panel-trigger"} aria-controls="file-sidebar" aria-expanded={open} aria-label={label} title={label} onClick={()=>{if(fullscreen){onExitFullscreen?.();c.openSidebar();}else c.toggleSidebar();}}><UiIcon name="panel" size={16}/>{inHeader&&<span>{ru?'Боковая панель':'Sidebar'}</span>}</button>;}
export function useFileFullscreen(){
 const [full,setFull]=useState(false);
 useEffect(()=>{
  if(!full)return;
  const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
  const surface=document.querySelector<HTMLElement>('.editor-fullscreen,.office-fullscreen,.graph-fullscreen');
  const focusable=()=>Array.from(surface?.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"],[contenteditable="true"]')??[]).filter(element=>element.getClientRects().length>0);
  surface?.querySelector<HTMLElement>('.file-view-controls button')?.focus();
  const close=(event:KeyboardEvent)=>{
   if(event.key==='Escape'){setFull(false);return;}
   if(event.key!=='Tab'||document.querySelector('dialog[open]'))return;
   const items=focusable(),first=items[0],last=items.at(-1);
   if(!first)return;
   if(event.shiftKey&&(document.activeElement===first||!surface?.contains(document.activeElement))){event.preventDefault();last?.focus();}
   else if(!event.shiftKey&&(document.activeElement===last||!surface?.contains(document.activeElement))){event.preventDefault();first.focus();}
  };
  window.addEventListener('keydown',close);
  return()=>{window.removeEventListener('keydown',close);if(previous?.isConnected)previous.focus({preventScroll:true});};
 },[full]);
 return [full,setFull] as const;
}
export function FileViewControls({full,setFull}:{full:boolean;setFull:(v:boolean)=>void}){const c=useContext(FileChromeContext);if(!c)return null;const ru=document.documentElement.lang==='ru';return <span className="file-view-controls"><button type="button" aria-pressed={full} onClick={()=>setFull(!full)}>{full?(ru?'Выйти из полного экрана':'Exit full screen'):(ru?'На весь экран':'Full screen')}</button>{full&&<FileInfoToggle fullscreen/>}<FilePanelToggle fullscreen={full} onExitFullscreen={()=>setFull(false)}/></span>;}
export function FilePreviewWorkspace({children,title}:{children:ReactNode;title:string}){const [full,setFull]=useFileFullscreen(),context=useContext(FileChromeContext);if(!context)return <>{children}</>;return <section className={'file-preview-workspace'+(full?' editor-fullscreen':'')}><FileActionBar/><div className="file-preview-toolbar"><span>{title}</span><FileViewControls full={full} setFull={setFull}/></div>{children}</section>;}
