import {api} from './api.ts';
import {rasterImage,rasterWithinLimit} from '../../shared/raster-image.ts';
/** Both editors send the selected file verbatim, including animation and metadata. */
export async function uploadEditorAttachment(file:File,documentId:string,csrf:string,ru=false,options:{maxBytes?:number;imageOnly?:boolean}={}){
 const base='/api/documents/'+encodeURIComponent(documentId)+'/attachments';
 const maxBytes=options.maxBytes??(await api<{maxBytes:number}>(base)).maxBytes;
 if(file.size>maxBytes)throw new Error((ru?'Файл превышает лимит: ':'File exceeds limit: ')+file.name);
 const bytes=new Uint8Array(await file.arrayBuffer()),image=rasterImage(bytes);
 if(image&&!rasterWithinLimit(image))throw new Error(ru?'Слишком большое изображение':'Image is too large');
 if(options.imageOnly&&!image)throw new Error(ru?'Формат изображения не поддерживается':'Image format is not supported');
 let binary='';for(let offset=0;offset<bytes.length;offset+=8192)binary+=String.fromCharCode(...bytes.subarray(offset,offset+8192));
 const result=await api<{id:string}>(base,{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify({name:file.name,contentType:file.type||image?.contentType||'application/octet-stream',data:btoa(binary)})});
 return {id:result.id,image:!!image,url:base+'/'+encodeURIComponent(result.id)+(image?'/image':'/content')};
}
