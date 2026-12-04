import {useContext,useEffect,useRef} from 'react';
import type {DocumentInfo} from './api.ts';
import {FileChromeContext} from './FileChrome.tsx';
import UiIcon from './UiIcon.tsx';
import './file-information.css';

export default function FileInformation({document:info,onClose}:{document:DocumentInfo;onClose:()=>void}){
 const chrome=useContext(FileChromeContext),dialog=useRef<HTMLDialogElement>(null);
 const ru=document.documentElement.lang==='ru';
 useEffect(()=>{const element=dialog.current,previous=document.activeElement instanceof HTMLElement?document.activeElement:null;if(element&&!element.open)element.showModal();return()=>{element?.close();if(previous?.isConnected)previous.focus({preventScroll:true});};},[]);
 return <dialog ref={dialog} id="file-information" className="file-information" aria-labelledby="file-information-title" onKeyDown={event=>{if(event.key==='Escape')event.stopPropagation();}} onCancel={event=>{event.preventDefault();onClose();}}>
  <header className="file-information-heading"><h2 id="file-information-title">{ru?'Информация о файле':'File information'}</h2><button type="button" className="icon-button" aria-label={ru?'Закрыть информацию о файле':'Close file information'} onClick={onClose}><UiIcon name="close" size={18}/></button></header>
  <p className="file-information-name">{info.title}</p>
  <dl className="document-facts">
   <div><dt>{ru?'Формат':'Format'}</dt><dd>{info.format.toUpperCase()}</dd></div>
   <div><dt>{ru?'Ревизия':'Revision'}</dt><dd>{info.revision}</dd></div>
   <div><dt>{ru?'Ваш доступ':'Your access'}</dt><dd>{info.capabilities.write?(ru?'Редактирование':'Can edit'):(ru?'Просмотр':'View only')}</dd></div>
  </dl>
  <div className="file-information-actions">{chrome?.external}{chrome?.recovery}{chrome?.original}</div>
  {chrome?.trash&&<div className="document-panel-actions">{chrome.trash}</div>}
 </dialog>;
}
