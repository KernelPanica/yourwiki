import {useEffect,useId,useRef,useState,type FormEvent} from 'react';
import {mountDialog,noticeRole,submissionGuard} from '@yourworkspace/client/interactions';
import {Notice,tr} from './shared.tsx';
import './purge-confirmation.css';

export default function PurgeConfirmation({name,pending,error,onCancel,onConfirm}:{name:string;pending:boolean;error:unknown;onCancel:()=>void;onConfirm:(name:string)=>Promise<void>}){
 const dialog=useRef<HTMLDialogElement>(null);
 const input=useRef<HTMLInputElement>(null);
 const guard=useRef(submissionGuard()).current;
 const id=useId();
 const [confirmation,setConfirmation]=useState('');
 const [submitting,setSubmitting]=useState(false);
 const [failure,setFailure]=useState<unknown>(null);
 const busy=pending||submitting;
 const cancel=useRef(onCancel);
 cancel.current=()=>{if(!pending&&!guard.busy)onCancel();};
 useEffect(()=>{
  if(dialog.current)return mountDialog(dialog.current,{initialFocus:input.current,requestClose:()=>cancel.current()});
 },[]);
 function submit(event:FormEvent){
  event.preventDefault();
  if(pending||confirmation!==name)return;
  void guard.run(async()=>{
   setFailure(null);
   setSubmitting(true);
   try{await onConfirm(confirmation);}
   catch(cause){setFailure(cause);}
   finally{setSubmitting(false);}
  });
 }
 return <dialog ref={dialog} className="purge-confirmation" aria-labelledby={id+'-title'} aria-describedby={id+'-description'} aria-modal="true" tabIndex={-1}>
  <h2 id={id+'-title'}>{tr('Безвозвратное удаление','Permanent deletion')}</h2>
  <p id={id+'-description'}>{tr('Объект и его содержимое нельзя будет восстановить через YourWiki. Для подтверждения введите точное имя:','The object and its contents cannot be restored through YourWiki. Enter its exact name to confirm:')} <strong>{name}</strong></p>
  <form onSubmit={submit} aria-busy={busy}>
   <label>{tr('Имя объекта','Object name')}<input ref={input} autoComplete="off" spellCheck={false} required value={confirmation} disabled={busy} onChange={event=>setConfirmation(event.target.value)}/></label>
   <Notice error={error||failure}/>
   <footer><button type="button" disabled={busy} onClick={()=>cancel.current()}>{tr('Отмена','Cancel')}</button><button type="submit" disabled={busy||confirmation!==name}>{tr('Удалить навсегда','Purge permanently')}</button></footer>
  </form>
  {busy&&<p role={noticeRole('info')}>{tr('Удаление…','Deleting…')}</p>}
 </dialog>;
}
