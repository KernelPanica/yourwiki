import {avatarInitials} from '@yourworkspace/core';
import {renderAvatar} from '@yourworkspace/shell-ui';
import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
type User={id:string;name:string;username?:string;avatar?:string|null};
function Avatar({user}:{user:User}){
 const [failed,setFailed]=useState(false);
 useEffect(()=>setFailed(false),[user.avatar]);
 return <span className="file-editor-avatar" onErrorCapture={()=>setFailed(true)} dangerouslySetInnerHTML={{__html:renderAvatar({name:user.name,initials:avatarInitials(user.name,'words'),...(user.avatar&&!failed?{src:user.avatar}:{})})}}/>;
}
export default function ContributorProfile({user,ru}:{user:User;ru:boolean}){
 const [open,setOpen]=useState(false),[position,setPosition]=useState<{left:number;top:number}|null>(null),button=useRef<HTMLButtonElement>(null),card=useRef<HTMLDivElement>(null),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),id=useId();
 const keep=()=>{clearTimeout(timer.current);setOpen(true);},leave=()=>{clearTimeout(timer.current);timer.current=setTimeout(()=>setOpen(false),150);},close=()=>{clearTimeout(timer.current);setOpen(false);};
 useEffect(()=>()=>clearTimeout(timer.current),[]);
 useLayoutEffect(()=>{if(!open){setPosition(null);return;}const place=()=>{if(!button.current||!card.current)return;const rect=button.current.getBoundingClientRect(),height=card.current.offsetHeight,width=card.current.offsetWidth;setPosition({left:Math.max(12,Math.min(rect.left,innerWidth-width-12)),top:Math.max(12,rect.bottom+height+20<=innerHeight?rect.bottom+8:rect.top-height-8)});};place();window.addEventListener('resize',place);window.addEventListener('scroll',place,true);return()=>{window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);};},[open,user.name,user.username,user.avatar]);
 useEffect(()=>{if(!open)return;const outside=(event:PointerEvent)=>{if(!button.current?.contains(event.target as Node)&&!card.current?.contains(event.target as Node))close();},key=(event:KeyboardEvent)=>{if(event.key==='Escape')close();};document.addEventListener('pointerdown',outside);document.addEventListener('keydown',key);return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key);};},[open]);
 return <><button ref={button} type="button" className="file-contributor" aria-label={user.name} aria-describedby={open?id:undefined} aria-expanded={open} onMouseEnter={keep} onMouseLeave={leave} onFocus={keep} onBlur={close} onClick={keep}><Avatar user={user}/></button>{open&&createPortal(<div ref={card} id={id} role="tooltip" className="contributor-profile" onMouseEnter={keep} onMouseLeave={leave} style={{position:'fixed',left:position?.left??0,top:position?.top??0,visibility:position?'visible':'hidden'}}><Avatar user={user}/><div><strong>{user.name}</strong>{user.username&&<p className="contributor-username">@{user.username}</p>}<p className="contributor-caption">{ru?'Участник этого файла':'Contributor to this file'}</p></div></div>,document.body)}</>;
}
