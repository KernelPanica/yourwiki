import {useEffect,useRef} from 'react';
import {mountAccentPicker} from '@yourworkspace/tokens/accent';

export default function AccentPicker(){
 const host=useRef<HTMLDivElement>(null),locale=document.documentElement.lang;
 useEffect(()=>{
  if(host.current)return mountAccentPicker(host.current,'yourwiki',locale);
 },[locale]);
 return <div ref={host}/>;
}
