import {useMemo} from 'react';
import {MarkdownEditor,type MarkdownEditorAdapters} from '@yourworkspace/markdown-editor';
import './github-markdown.css';
import MarkdownPreview from './MarkdownPreview.tsx';
import {api} from './api.ts';
import {uploadEditorAttachment} from './attachment-upload.ts';

type Props={source:string;baseline:string;documentId:string;csrf:string;readOnly:boolean;onChange:(source:string)=>void;onSave:()=>void};

export default function GithubMarkdownEditor(props:Props){
 const {documentId,csrf}=props;
 const ru=document.documentElement.lang.startsWith('ru');
 const adapters=useMemo<MarkdownEditorAdapters>(()=>({
  async uploadFiles(files,options){
   const policy=await api<{maxBytes:number}>('/api/documents/'+encodeURIComponent(documentId)+'/attachments');
   const inserts:string[]=[];
   for(const original of files){
    const result=await uploadEditorAttachment(original,documentId,csrf,ru,{maxBytes:policy.maxBytes,imageOnly:options?.imageOnly??false});
    inserts.push((result.image?'!':'')+'['+original.name.replace(/[\[\]\\]/g,'\\$&')+']('+result.url+')\n');
   }
   return inserts.join('');
  },
  async suggest(kind,query){return (await api<{items:{label:string;detail:string;insert:string}[]}>('/api/documents/'+encodeURIComponent(documentId)+'/text/suggestions',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify({kind,query})})).items;},
  savedReplies:{
   async list(){return (await api<{items:{id:string;title:string;body:string}[]}>('/api/markdown/saved-replies')).items;},
   create(title,body){return api('/api/markdown/saved-replies',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify({title,body})});},
   async remove(id){await api('/api/markdown/saved-replies/'+encodeURIComponent(id),{method:'DELETE',headers:{'x-csrf-token':csrf}});},
  },
 }),[documentId,csrf,ru]);
 return <MarkdownEditor compact initialTab="write" key={documentId} {...props} language={ru?'ru':'en'} scopeKey={documentId+':'+csrf} styleNonce={document.querySelector<HTMLMetaElement>('meta[name="yourwiki-style-nonce"]')?.content} adapters={adapters} renderPreview={source=><MarkdownPreview source={source} documentId={documentId} csrf={csrf}/>}/>;
}
