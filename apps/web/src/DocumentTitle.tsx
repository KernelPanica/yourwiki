import {consumeDocumentIntent} from './document-actions.ts';
import {Button} from '@yourworkspace/ui';
import '@yourworkspace/tokens/styles.css';
import '@yourworkspace/ui/styles.css';
import {useEffect,useId,useRef,useState,type FormEvent} from 'react';
import {api,ApiError,isAborted} from './api.ts';
import {publishChanges} from './live-updates.ts';
import UiIcon from './UiIcon.tsx';
import './document-title.css';

type RenamedDocument={id:string;title:string};
type Props={documentId:string;title:string;canRename:boolean;csrf:string;ru:boolean;onRenamed:(document:RenamedDocument)=>void;onSessionLost:()=>void};

export default function DocumentTitle({documentId,title,canRename,csrf,ru,onRenamed,onSessionLost}:Props){
 const [editing,setEditing]=useState(false),[draft,setDraft]=useState(title),[baseTitle,setBaseTitle]=useState(title);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false);
 const errorId=useId();
 const input=useRef<HTMLInputElement>(null),button=useRef<HTMLButtonElement>(null),request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 useEffect(()=>{if(editing){input.current?.focus();input.current?.select();}},[editing]);
 useEffect(()=>{if(!canRename){request.current?.abort();setEditing(false);setBusy(false);}},[canRename]);
 useEffect(()=>{if(consumeDocumentIntent('rename')&&canRename)open();},[documentId,canRename]);
 function close(){
  setEditing(false);setError('');
  requestAnimationFrame(()=>button.current?.focus());
 }
 function open(){
  setDraft(title);setBaseTitle(title);setError('');setSaved(false);setEditing(true);
 }
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(busy||!canRename)return;
  const name=draft.trim();
  if(!name||name.length>200||/[\\/\x00-\x1f\x7f]/.test(name)){
   setError(ru?'Введите название до 200 символов без слешей и управляющих символов.':'Enter a name of up to 200 characters without slashes or control characters.');
   input.current?.focus();return;
  }
  if(name===title){close();return;}
  const control=new AbortController();request.current=control;setBusy(true);setError('');
  try{
   const renamed=await api<RenamedDocument>('/api/documents/'+encodeURIComponent(documentId),{method:'PATCH',signal:control.signal,headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify({title:name,baseTitle})});
   onRenamed(renamed);setSaved(true);close();publishChanges({type:'documents',documentIds:[documentId]});
  }catch(cause){
   if(control.signal.aborted||isAborted(cause))return;
   if(cause instanceof ApiError&&cause.code==='SESSION_REQUIRED'){onSessionLost();return;}
   if(cause instanceof ApiError&&cause.code==='CONFLICT'){
    try{
     const current=await api<RenamedDocument>('/api/documents/'+encodeURIComponent(documentId),{signal:control.signal});
     onRenamed(current);setBaseTitle(current.title);
     setError(ru?'Название изменено на «'+current.title+'». Проверьте введённое название и сохраните снова.':'The name changed to “'+current.title+'”. Review your name and save again.');
    }catch{if(!control.signal.aborted)setError(ru?'Название изменилось. Закройте переименование и откройте его снова.':'The name changed. Close and reopen Rename to try again.');}
   }else setError(cause instanceof ApiError&&['ACCESS_DENIED','NOT_FOUND'].includes(cause.code)?(ru?'Не удалось переименовать файл. Проверьте доступ и обновите список.':'Could not rename the file. Check your access and refresh the list.'):(ru?'Не удалось сохранить название. Повторите попытку.':'Could not save the name. Try again.'));
  }finally{if(request.current===control){request.current=null;setBusy(false);}}
 }
 return <div className="document-title">
  {(!editing||!canRename)&&<div className="document-title-heading"><h1 aria-label={title}>
    {canRename?<Button ref={button} variant="ghost" className="document-rename-button" type="button" onClick={open}
      aria-label={ru?'Переименовать файл':'Rename file'} title={(ru?'Переименовать: ':'Rename: ')+title}>
      <span className="document-title-text">{title}</span><UiIcon name="edit" size={15}/>
    </Button>:title}
  </h1></div>}
  {editing&&canRename&&<form className="document-rename-form" onSubmit={submit} aria-busy={busy} onKeyDown={event=>{if(event.key==='Escape'&&!busy){event.preventDefault();event.stopPropagation();close();}}}>
   <label><span className="sr-only">{ru?'Название файла':'File name'}</span><input ref={input} value={draft} onChange={event=>setDraft(event.target.value)} maxLength={200} required disabled={busy} aria-invalid={!!error} aria-describedby={error?errorId:undefined}/></label>
   <button type="submit" disabled={busy}>{busy?(ru?'Сохранение…':'Saving…'):(ru?'Сохранить название':'Save name')}</button>
   <button type="button" disabled={busy} onClick={close}>{ru?'Отмена':'Cancel'}</button>
   {error&&<p id={errorId} className="document-rename-error" role="alert">{error}</p>}
  </form>}
  {saved&&!editing&&<span className="sr-only" role="status">{ru?'Название сохранено':'Name saved'}</span>}
 </div>;
}
