import {recentMetricsBlock} from './recent-metrics.ts';
import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import {full as emoji} from 'markdown-it-emoji';
import texmath from 'markdown-it-texmath';
import katex from 'katex';
import hljs from 'highlight.js/lib/common';
import sanitize from 'sanitize-html';
type Options={documentId?:string;renderMetrics?:()=>string;resolveReference?:(id:string)=>{title:string;url:string}|null};
export function renderGithubMarkdown(source:string,options:Options={}){
 if(Buffer.byteLength(source)>4*1024**2)throw new Error('PAYLOAD_TOO_LARGE');
 const md:any=new MarkdownIt({html:true,linkify:true,typographer:false,highlight:(code,language):string=>{if(language==='mermaid')return '<pre class="mermaid-source"><code>'+md.utils.escapeHtml(code.slice(0,50000))+'</code></pre>';if(language&&hljs.getLanguage(language))try{return hljs.highlight(code,{language,ignoreIllegals:true}).value;}catch{}return '';}}).use(footnote).use(emoji).use(texmath,{engine:katex,delimiters:'dollars',katexOptions:{trust:false,throwOnError:false,maxExpand:500,maxSize:10,strict:'ignore'}});
 // Keep the alternate (label)[url] spelling local to the inline parser, so
 // code blocks, inline code and stored Markdown remain untouched.
 md.inline.ruler.before('text','alternate_link',(state:any,silent:boolean)=>{
  if(state.linkLevel>0||state.src[state.pos]!=='(')return false;
  const match=/^\(([^()\[\]\n]{1,512})\)\[([^\[\]\s()]{1,2048})\]/.exec(state.src.slice(state.pos,state.posMax));
  if(!match)return false;
  const raw=match[2],href=md.normalizeLink(/^https?:\/\//i.test(raw)?raw:'https://'+raw);
  try{const url=new URL(href);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||!url.hostname.includes('.')||!md.validateLink(href))return false;}catch{return false;}
  if(!silent){const open=state.push('link_open','a',1);open.attrSet('href',href);const label=state.push('text','',0);label.content=match[1];state.push('link_close','a',-1);}
  state.pos+=match[0].length;
  return true;
 });
 // The stock text scanner treats '(' as plain text. Stop there to give the
 // alternate link rule a chance; the parser consumes unmatched '(' literally.
 md.inline.ruler.at('text',(state:any,silent:boolean)=>{
  let end=state.pos;
  while(end<state.posMax&&!/[\n!#$%&*+\-:<=>@\[\\\]\^_`{}~(]/.test(state.src[end]))end++;
  if(end===state.pos)return false;
  if(!silent)state.pending+=state.src.slice(state.pos,end);
  state.pos=end;
  return true;
 });
 const renderFence=md.renderer.rules.fence;
 let renderedMetrics=false;
 md.renderer.rules.fence=(tokens:any,index:number,options_:any,env:any,self:any)=>{
  const token=tokens[index];
  if(!renderedMetrics&&options.renderMetrics&&token.info.trim()===recentMetricsBlock&&!token.content.trim()){
   renderedMetrics=true;
   return options.renderMetrics();
  }
  return renderFence(tokens,index,options_,env,self);
 };
 md.inline.ruler.before('link','resource_reference',(state:any,silent:boolean)=>{const m=/^\[\[resource:([A-Za-z0-9_.:-]{1,128})\]\]/.exec(state.src.slice(state.pos));if(!m)return false;if(!silent){const token=state.push('resource_reference','',0);token.content=m[1];}state.pos+=m[0].length;return true;});
 md.renderer.rules.resource_reference=(tokens:any,index:number)=>{const value=options.resolveReference?.(tokens[index].content);return value?'<span class="text-resource-reference"><a href="'+md.utils.escapeHtml(value.url)+'">'+md.utils.escapeHtml(value.title)+'</a></span>':'';};
 md.renderer.rules.image=(tokens:any,index:number)=>{const t=tokens[index],src=t.attrGet('src')??'',alt=md.utils.escapeHtml(t.content);if(options.documentId&&src.startsWith('/api/documents/'+encodeURIComponent(options.documentId)+'/attachments/')&&/^\/api\/documents\/[^/]+\/attachments\/[A-Za-z0-9_.:-]+\/image$/.test(src))return '<img src="'+md.utils.escapeHtml(src)+'" alt="'+alt+'" loading="lazy" referrerpolicy="no-referrer">';return '<span class="markdown-image-placeholder">'+alt+'</span>';};
 const slugs=new Map<string,number>();md.renderer.rules.heading_open=(tokens:any,index:number)=>{const text=(tokens[index+1]?.content??'').toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu,'').trim().replace(/\s/g,'-'),n=slugs.get(text)??0;slugs.set(text,n+1);return '<'+tokens[index].tag+' id="'+md.utils.escapeHtml(text+(n?'-'+n:''))+'">';};
 md.core.ruler.after('inline','github_structures',(state:any)=>{for(let i=0;i<state.tokens.length;i++){const token=state.tokens[i];if(token.type!=='inline')continue;const first=token.children?.[0];if(!first||first.type!=='text')continue;const task=/^\[([ xX])\]\s+/.exec(first.content);if(task&&state.tokens.slice(Math.max(0,i-3),i).some((t:any)=>t.type==='list_item_open')){first.content=first.content.slice(task[0].length);const input=new state.Token('html_inline','',0);input.content='<input type="checkbox" disabled'+(task[1].toLowerCase()==='x'?' checked':'')+'>';token.children.unshift(input);}const alert=/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\n|$)/.exec(token.content);if(alert){const open=state.tokens[i-2];if(open?.type==='blockquote_open'){open.attrJoin('class','markdown-alert markdown-alert-'+alert[1].toLowerCase());first.content=first.content.replace(/^\[![A-Z]+\]/,'');const title=new state.Token('html_inline','',0);title.content='<strong class="markdown-alert-title">'+alert[1]+'</strong>';token.children.unshift(title);}}}});
 const html=md.render(source);
 return sanitize(html,{allowedTags:[...sanitize.defaults.allowedTags,'details','summary','figure','figcaption','label','meter','del','s','kbd','sub','sup','mark','input','img','svg','path','line','math','semantics','annotation','mrow','mi','mo','mn','msup','msub','mfrac','mtext','mtable','mtr','mtd','mspace','mover','munder','munderover','msubsup','msqrt','mroot','mpadded','mstyle','menclose'],allowedAttributes:{'*':['class','id','aria-hidden','style'],a:['href','title','rel'],svg:['xmlns','width','height','viewbox','viewBox','preserveaspectratio','preserveAspectRatio'],path:['d'],line:['x1','x2','y1','y2','stroke-width'],img:['src','alt','title','loading','referrerpolicy'],input:['type','checked','disabled'],meter:['max','value'],ol:['start'],details:['open'],math:['xmlns','display'],annotation:['encoding'],mo:['stretchy','fence','separator','lspace','rspace'],mspace:['width','height','depth'],mtd:['columnalign'],mtable:['columnalign','columnspacing','rowspacing'],mstyle:['displaystyle','scriptlevel'],mpadded:['width','height','depth','lspace','voffset']},allowedSchemes:['http','https','mailto'],allowProtocolRelative:false,allowedStyles:{'*':{'font-size':[/^[\d.]+(?:em|ex|px|%)$/],'border-bottom-width':[/^[\d.]+(?:em|ex|px)$/],'border-top-width':[/^[\d.]+(?:em|ex|px)$/],'height':[/^-?[\d.]+(?:em|ex|px|%)$/],'width':[/^-?[\d.]+(?:em|ex|px|%)$/],'min-width':[/^-?[\d.]+(?:em|ex|px|%)$/],'vertical-align':[/^-?[\d.]+(?:em|ex|px|%)$/],'top':[/^-?[\d.]+(?:em|ex|px|%)$/],'margin-left':[/^-?[\d.]+(?:em|ex|px|%)$/],'margin-right':[/^-?[\d.]+(?:em|ex|px|%)$/],'padding-left':[/^-?[\d.]+(?:em|ex|px|%)$/],'position':[/^relative$/],'color':[/^(?:#[a-f\d]{3,8}|[a-z]+)$/i]}},transformTags:{img:(_tag,attrs):{tagName:string;attribs:Record<string,string>}=>({tagName:options.documentId&&attrs.src?.startsWith('/api/documents/'+encodeURIComponent(options.documentId)+'/attachments/')&&/^\/api\/documents\/[^/]+\/attachments\/[A-Za-z0-9_.:-]+\/image$/.test(attrs.src)?'img':'span',attribs:options.documentId&&attrs.src?.startsWith('/api/documents/'+encodeURIComponent(options.documentId)+'/attachments/')&&/^\/api\/documents\/[^/]+\/attachments\/[A-Za-z0-9_.:-]+\/image$/.test(attrs.src)?{src:attrs.src,alt:attrs.alt??'',loading:'lazy',referrerpolicy:'no-referrer'}:{class:'markdown-image-placeholder'}}),a:(tag,attrs)=>({tagName:tag,attribs:{...attrs,rel:'noopener noreferrer'}}),input:(_tag,attrs)=>({tagName:attrs.type==='checkbox'?'input':'span',attribs:attrs.type==='checkbox'?{type:'checkbox',disabled:'',...(Object.hasOwn(attrs,'checked')?{checked:''}:{})}:{}})}});
}

/** Resolve database-backed blocks before entering the synchronous Markdown renderer. */
export async function renderGithubMarkdownAsync(source:string,options:{documentId?:string;renderMetrics?:()=>Promise<string>;resolveReference?:(id:string)=>Promise<{title:string;url:string}|null>}={}){
 const references=new Map<string,{title:string;url:string}|null>();
 renderGithubMarkdown(source,{documentId:options.documentId,resolveReference:id=>{references.set(id,null);return null;}});
 for(const id of references.keys())references.set(id,await options.resolveReference?.(id)??null);
 const metrics=options.renderMetrics?await options.renderMetrics():'';
 return renderGithubMarkdown(source,{documentId:options.documentId,renderMetrics:()=>metrics,resolveReference:id=>references.get(id)??null});
}
