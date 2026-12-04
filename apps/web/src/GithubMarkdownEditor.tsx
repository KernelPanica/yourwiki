import {useMemo} from 'react';
import {MarkdownEditor,type MarkdownEditorAdapters} from '@yourworkspace/markdown-editor';
import '@yourworkspace/markdown-editor/styles.css';
import MarkdownPreview from './MarkdownPreview.tsx';
import {api} from './api.ts';

type Props={source:string;baseline:string;documentId:string;csrf:string;readOnly:boolean;onChange:(source:string)=>void;onSave:()=>void};

export default function GithubMarkdownEditor(props:Props){
 const {documentId,csrf}=props;
 const ru=document.documentElement.lang.startsWith('ru');
 const adapters=useMemo<MarkdownEditorAdapters>(()=>({
  async uploadFiles(files){
   const policy=await api<{maxBytes:number}>('/api/documents/'+encodeURIComponent(documentId)+'/attachments');
   const inserts:string[]=[];
   for(const original of files){
    if(original.size>policy.maxBytes)throw new Error((ru?'Файл превышает лимит: ':'File exceeds limit: ')+original.name);
    let file:Blob=original,name=original.name;
    if(original.type.startsWith('image/')){
     const bitmap=await createImageBitmap(original);
     try{
      if(bitmap.width*bitmap.height>40_000_000)throw new Error(ru?'Слишком большое изображение':'Image is too large');
      const canvas=document.createElement('canvas'),ratio=Math.min(1,2000/Math.max(bitmap.width,bitmap.height));
      canvas.width=Math.max(1,Math.round(bitmap.width*ratio));canvas.height=Math.max(1,Math.round(bitmap.height*ratio));
      canvas.getContext('2d')!.drawImage(bitmap,0,0,canvas.width,canvas.height);
      file=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('IMAGE_FAILED')),'image/png'));
      name=name.replace(/\.[^.]+$/,'')+'.png';
     }finally{bitmap.close();}
    }
    if(file.size>policy.maxBytes)throw new Error('PAYLOAD_TOO_LARGE');
    const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file);});
    const result=await api<{id:string}>('/api/documents/'+encodeURIComponent(documentId)+'/attachments',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify({name,contentType:file.type||'application/octet-stream',data})});
    const image=file.type==='image/png';
    inserts.push((image?'!':'')+'['+name.replace(/[\[\]\\]/g,'\\$&')+'](/api/documents/'+encodeURIComponent(documentId)+'/attachments/'+encodeURIComponent(result.id)+(image?'/image':'/content')+')\n');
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
 return <MarkdownEditor key={documentId} {...props} language={ru?'ru':'en'} scopeKey={documentId+':'+csrf} styleNonce={document.querySelector<HTMLMetaElement>('meta[name="yourwiki-style-nonce"]')?.content} adapters={adapters} renderPreview={source=><MarkdownPreview source={source} documentId={documentId} csrf={csrf}/>}/>;
}
