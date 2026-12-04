import {Breadcrumbs} from '@yourworkspace/ui';
import type {MouseEvent} from 'react';
import type {DocumentInfo} from './api.ts';

function follow(event:MouseEvent<HTMLAnchorElement>){
  if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  event.preventDefault();
  const href=event.currentTarget.getAttribute('href');
  if(href&&location.pathname!==href)window.dispatchEvent(new CustomEvent('yourwiki:navigate',{detail:href}));
}

export default function DocumentBreadcrumbs({document:documentInfo}:{document:DocumentInfo}){
  const ru=document.documentElement.lang.startsWith('ru');
  return <Breadcrumbs className="document-breadcrumbs" label={ru?'Путь к файлу':'File path'} trailingSeparator items={[
    {id:'files',label:ru?'Файлы':'Files',href:'/',onClick:follow},
    ...(documentInfo.breadcrumbs??[]).map(folder=>({id:'folder:'+folder.id,label:folder.title,href:'/folders/'+encodeURIComponent(folder.id),onClick:follow})),
  ]}/>;
}
