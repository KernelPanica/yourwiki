import {validateGraph} from '../content-parity/validation.ts';
const escape=(value:string)=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
/** Text-only canvas rendition. Never copy extension fields, URLs or file references. */
export function canvasPreviewHtml(source:string){
 validateGraph(source,'canvas');const value=JSON.parse(source),data=value.format==='yourwiki'?value.data:value;
 const visible=Object.values(data.nodes??{}).filter((node:any)=>node.hidden!==true&&node.hidden!==1&&node.visible!==false) as any[];
 const content=visible.map(node=>node.type==='text'&&typeof node.text==='string'?`<section><pre>${escape(node.text)}</pre></section>`:node.type==='group'&&typeof node.label==='string'?`<h2>${escape(node.label)}</h2>`:'').join('');
 return '<!doctype html><meta charset="utf-8"><title>Canvas text preview</title><style>pre{white-space:pre-wrap;overflow-wrap:anywhere}body{font-family:sans-serif}</style>'+content;
}

import {SaxesParser} from 'saxes';
import {inflateRawSync} from 'node:zlib';
import {graphBytes} from '../content-parity/validation.ts';
type Cell={id:string;parent:string;value:string;visible:string;collapsed:string;vertex:string;style:string};
/** Conservative plain-label subset. Unsupported XML/HTML fails closed, never emits source. */
export function drawioPreviewHtml(source:string){
 validateGraph(source,'drawio');let remaining=graphBytes,count=0;
 const cell=(attrs:Record<string,any>):Cell=>{if(++count>20000)throw new Error('GRAPH_LIMIT');return {id:String(attrs.id??''),parent:String(attrs.parent??''),value:String(attrs.value??''),visible:String(attrs.visible??'1'),collapsed:String(attrs.collapsed??'0'),vertex:String(attrs.vertex??'0'),style:String(attrs.style??'')};};
 function xmlPages(xml:string,nested=false):Cell[][]{
  const parser=new SaxesParser(),pages:Cell[][]=[];let cells:Cell[]=[],compressed='',diagram=false,model=false,root='',depth=0;
  parser.on('doctype',()=>{throw new Error('UNSUPPORTED_GRAPH');});parser.on('error',error=>{throw error;});
  parser.on('opentag',tag=>{if(++depth>100)throw new Error('GRAPH_LIMIT');if(!root){root=tag.name;if(nested&&root!=='mxGraphModel')throw new Error('UNSUPPORTED_GRAPH');}if(tag.name==='diagram'){if(nested||diagram)throw new Error('UNSUPPORTED_GRAPH');diagram=true;model=false;compressed='';cells=[];}if(tag.name==='mxGraphModel')model=true;if(tag.name==='mxCell')cells.push(cell(tag.attributes));});
  parser.on('text',text=>{if(diagram&&!model)compressed+=text;});
  parser.on('closetag',tag=>{depth--;if(tag.name==='diagram'){if(model)pages.push(cells);else{const encoded=compressed.replace(/\s/g,'');if(!encoded||!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)||remaining<=0)throw new Error('UNSUPPORTED_GRAPH');const output=inflateRawSync(Buffer.from(encoded,'base64'),{maxOutputLength:remaining});remaining-=output.length;const decoded=decodeURIComponent(new TextDecoder('utf-8',{fatal:true}).decode(output));remaining-=Buffer.byteLength(decoded);if(remaining<0)throw new Error('GRAPH_LIMIT');pages.push(...xmlPages(decoded,true));}diagram=false;cells=[];}});
  parser.write(xml).close();if(root==='mxGraphModel')pages.push(cells);else if(!['mxfile','diagram'].includes(root))throw new Error('UNSUPPORTED_GRAPH');if(!pages.length)throw new Error('UNSUPPORTED_GRAPH');return pages;
 }
 let pages:Cell[][];
 if(source.trimStart().startsWith('{')){const value=JSON.parse(source),data=value.data;pages=data.order.map((id:string)=>{const page=data.pages[id];if(!page||!Array.isArray(page.order))throw new Error('UNSUPPORTED_GRAPH');return page.order.map((id:string)=>{const item=page.cells?.[id];if(!item||item.tag!=='mxCell')throw new Error('UNSUPPORTED_GRAPH');return cell(item.attrs??{});});});}
 else pages=xmlPages(source);
 const content=pages.map(cells=>{const byId=new Map<string,Cell>();for(const item of cells){if(!item.id||byId.has(item.id))throw new Error('UNSUPPORTED_GRAPH');byId.set(item.id,item);}
  return cells.filter(item=>{if(item.vertex!=='1'||!item.value||/[<&]/.test(item.value)||/(?:^|;)(?:noLabel=1|textOpacity=0|opacity=0)(?:;|$)/.test(item.style))return false;let current:Cell|undefined=item,depth=0;const seen=new Set<string>();while(current){if(seen.has(current.id)||++depth>100)throw new Error('UNSUPPORTED_GRAPH');seen.add(current.id);if(current.visible!=='1'||current!==item&&current.collapsed!=='0')return false;if(!current.parent)break;const parent=byId.get(current.parent);if(!parent)throw new Error('UNSUPPORTED_GRAPH');current=parent;}return true;}).map(item=>`<p>${escape(item.value)}</p>`).join('');}).join('<hr>');
 return '<!doctype html><meta charset="utf-8"><title>Diagram text preview</title>'+content;
}
