import type {Database} from './database.ts';
import type {BlobStore} from './storage/blobs.ts';
import {HistoryRead,type HistoryEntry} from './history-read.ts';
import {DocumentError} from './document-errors.ts';
import {encodeHistoryArchive,type LegacyHistoryMetadata} from './history-archive.ts';
function kind(format:string){if(['md','markdown','txt','text','doc','docx','odt','rtf'].includes(format))return 'document';if(['xls','xlsx','ods','csv','tsv'].includes(format))return 'table';if(['ppt','pptx','odp'].includes(format))return 'presentation';if(['canvas','drawio'].includes(format))return format;return 'file';}
/** Exact v1 legacy records, or compatible full-file snapshots for locally captured history. */
export class HistoryExport{
 private reader:HistoryRead;private stop=new AbortController();private pending=new Set<Promise<unknown>>();
 constructor(db:Database,store:BlobStore){this.reader=new HistoryRead(db,store);}
 private async metadata(user:string,doc:string,item:HistoryEntry){
  const original=(await this.reader.legacyMetadata(user,doc,item.id));if(original)return original;
  return {saved_at:new Date(item.capturedAt).toISOString(),revision:item.sourceRevision,kind:kind(item.format),file_format:item.format,title:item.title,author:item.author.id?{id:item.author.id,name:item.author.name}:null,sha256:item.sha256,state_reference:''} satisfies LegacyHistoryMetadata;
 }
 async open(user:string,doc:string,options:{signal?:AbortSignal;authorize?:()=>void|Promise<unknown>}={}){const task=this.run(user,doc,options);this.pending.add(task);void task.then(()=>this.pending.delete(task),()=>this.pending.delete(task));return task;}
 private async run(user:string,doc:string,options:{signal?:AbortSignal;authorize?:()=>void|Promise<unknown>}){
  const signal=AbortSignal.any([this.stop.signal,...(options.signal?[options.signal]:[])]),reader=this.reader;
  const guard=async ()=>{signal.throwIfAborted();(await options.authorize?.());(await reader.authorizeExport(user,doc));};
  (await guard());const snapshot=(await reader.exportSnapshot(user,doc));
  const ids=async (after:number)=>(await reader.exportIds(user,doc,after,snapshot.high));
  const first=(await ids(0))[0],prepared=first?await reader.download(user,doc,first,{signal,authorize:options.authorize}):undefined;(await guard());const metadata=this.metadata.bind(this);
  async function* entries(){let after=0,count=0;for(;;){(await guard());const page=(await ids(after));if(!page.length)break;for(const id of page){(await guard());const value=id===first?prepared!:await reader.download(user,doc,id,{signal,authorize:options.authorize});(await guard());const original=(await metadata(user,doc,value.entry));yield {metadata:original,content:value.bytes};after=id;count++;}}(await guard());if(count!==snapshot.count)throw new DocumentError('HISTORY_CORRUPT');}
  async function* contents(){for await(const chunk of encodeHistoryArchive((await entries()),{signal})){(await guard());yield chunk;}(await guard());}
  return {entryCount:snapshot.count,bytes:(await contents())};
 }
 async close(){this.stop.abort(new DocumentError('HISTORY_CLOSED'));await Promise.allSettled([...this.pending]);await this.reader.close();}
}
