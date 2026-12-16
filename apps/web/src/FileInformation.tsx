import {Component,useContext,useEffect,useRef,type ReactNode} from 'react';
import type {DocumentInfo} from './api.ts';
import {FileChromeContext} from './FileChrome.tsx';
import UiIcon from './UiIcon.tsx';
import ProviderOperationTimeline from './ProviderOperationTimeline.tsx';
import './file-information.css';

/** Offline loading of an optional control must not remove the editor or the activity log. */
class FileInformationControl extends Component<{children:ReactNode},{failed:boolean}>{
 state={failed:false};
 private retry=()=>this.setState({failed:false});
 static getDerivedStateFromError(){return {failed:true};}
 componentDidMount(){window.addEventListener('online',this.retry);}
 componentWillUnmount(){window.removeEventListener('online',this.retry);}
 render(){const language=document.documentElement.lang;return this.state.failed?<div className="file-control-recovery"><p role="status" className="muted">{language==='ru'?'Часть действий с файлом не загрузилась. Документ остаётся открытым.':language==='es'?'Algunos controles no se cargaron. El documento sigue abierto.':'Some file controls could not load. The document remains open.'}</p><button type="button" onClick={this.retry}>{language==='ru'?'Повторить загрузку действий':language==='es'?'Reintentar cargar controles':'Retry loading controls'}</button></div>:this.props.children;}
}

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
  <div className="file-information-actions"><FileInformationControl>{chrome?.external}</FileInformationControl><FileInformationControl>{chrome?.recovery}</FileInformationControl><FileInformationControl>{chrome?.original}</FileInformationControl></div>
  <ProviderOperationTimeline/>
  {chrome?.trash&&<div className="document-panel-actions"><FileInformationControl>{chrome.trash}</FileInformationControl></div>}
 </dialog>;
}
