import {validateGraph} from '../content-parity/validation.ts';
const escape=(value:string)=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
/** Text-only canvas rendition. Never copy extension fields, URLs or file references. */
export function canvasPreviewHtml(source:string){
 validateGraph(source,'canvas');const value=JSON.parse(source),data=value.format==='yourwiki'?value.data:value;
 const visible=Object.values(data.nodes??{}).filter((node:any)=>node.hidden!==true&&node.hidden!==1&&node.visible!==false) as any[];
 const content=visible.map(node=>node.type==='text'&&typeof node.text==='string'?`<section><pre>${escape(node.text)}</pre></section>`:node.type==='group'&&typeof node.label==='string'?`<h2>${escape(node.label)}</h2>`:'').join('');
 return '<!doctype html><meta charset="utf-8"><title>Canvas text preview</title><style>pre{white-space:pre-wrap;overflow-wrap:anywhere}body{font-family:sans-serif}</style>'+content;
}
