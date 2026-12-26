import {request as httpRequest} from 'node:http';
import {dirname,join} from 'node:path';
/** Private rclone process boundary. No shell, credentials in argv, or raw stderr in errors. */
import {execFile,spawn} from 'node:child_process';
import {isAbsolute} from 'node:path';
import {ProviderError,type ProviderCheck} from '../providers/adapter.ts';
import {assertRcloneMounted} from '../providers/rclone-mount-guard.ts';
export type RcloneRuntime={binary:string;config:string;mount:string;staging:string};
export type RcloneEntry={ShadowedIds?:string[];Path:string;Name:string;ID:string;Size:number;ModTime:string;IsDir:boolean;MimeType:string;Hashes:Record<string,string>};
// All CLI remote arguments use the fixed drive: prefix; colons in POSIX names
// cannot select a different backend. Traversal and backslashes stay forbidden.
export function rclonePath(value:unknown):string{if(typeof value!=='string'||!value||value.length>4096||/[\\\x00-\x1f\x7f]/.test(value)||value.split('/').some(x=>!x||x==='.'||x==='..'))throw new ProviderError('PROVIDER_INVALID_REFERENCE');return value;}
function guardedPath(path:string,blocked?:ReadonlySet<string>){rclonePath(path);if(blocked){let prefix='';for(const part of path.split('/')){prefix=prefix?prefix+'/'+part:part;if(blocked.has(prefix))throw new ProviderError('PROVIDER_CONFLICT');}}return path;}
/** Google permits duplicate names. Ambiguous filesystem paths cannot be read or written safely. */
function catalogue(entries:RcloneEntry[]){
 const groups=new Map<string,RcloneEntry[]>(),ids=new Set<string>(),repeated=new Set<string>();
 for(const e of entries){
  if(ids.has(e.ID)) repeated.add(e.ID);
  ids.add(e.ID);
  const group=groups.get(e.Path);
  if(group) group.push(e); else groups.set(e.Path,[e]);
 }
 const blocked=new Set<string>(),selected:RcloneEntry[]=[];
 for(const [path,group] of groups){
  if(group.some(e=>repeated.has(e.ID))||group.length>1&&group.some(e=>e.IsDir||rcloneNativeFormat(e))){
   blocked.add(path);
   continue;
  }
  if(group.length===1){selected.push(group[0]);continue;}
  // Drive modification time, then a stable ID tie-break independent of listing order.
  group.sort((a,b)=>Date.parse(b.ModTime)-Date.parse(a.ModTime)||(a.ID<b.ID?-1:1));
  selected.push({...group[0],ShadowedIds:group.slice(1).map(e=>e.ID)});
 }
 const safe=selected.filter(e=>{
  let prefix='';
  for(const part of e.Path.split('/')){
   prefix=prefix?prefix+'/'+part:part;
   if(blocked.has(prefix))return false;
  }
  return true;
 });
 return {safe,blocked};
}
/** Counts only: never disclose Drive names, IDs, or metadata in process logs.
 * Diagnostics must not deduplicate rows or choose an object for an ambiguous path. */
function catalogueDiagnostics(entries:RcloneEntry[],safe:RcloneEntry[],blocked:ReadonlySet<string>){
 const firstIdByPath=new Map<string,string>(),firstPathById=new Map<string,string>();
 const duplicatePaths=new Set<string>(),duplicateIds=new Set<string>(),conflictingPaths=new Set<string>(),aliasedIds=new Set<string>(),blockedDirectories=new Set<string>();
 let directlyBlockedRows=0;
 for(const e of entries){
  if(firstIdByPath.has(e.Path)){duplicatePaths.add(e.Path);if(firstIdByPath.get(e.Path)!==e.ID)conflictingPaths.add(e.Path);}else firstIdByPath.set(e.Path,e.ID);
  if(firstPathById.has(e.ID)){duplicateIds.add(e.ID);if(firstPathById.get(e.ID)!==e.Path)aliasedIds.add(e.ID);}else firstPathById.set(e.ID,e.Path);
  if(blocked.has(e.Path)){directlyBlockedRows++;if(e.IsDir)blockedDirectories.add(e.Path);}
 }
 return {duplicatePaths:duplicatePaths.size,duplicateIds:duplicateIds.size,conflictingPaths:conflictingPaths.size,aliasedIds:aliasedIds.size,blockedDirectories:blockedDirectories.size,descendantsOmitted:entries.length-safe.reduce((count,e)=>count+1+(e.ShadowedIds?.length??0),0)-directlyBlockedRows};
}
const nativeFormats:Record<string,string>={'application/vnd.google-apps.document':'docx','application/vnd.google-apps.spreadsheet':'xlsx','application/vnd.google-apps.presentation':'pptx'};
export function rcloneNativeFormat(e:Pick<RcloneEntry,'MimeType'|'IsDir'>){return !e.IsDir?nativeFormats[e.MimeType]:undefined;}
const nativeExportMimes:Record<string,string>={docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation'};
export function rcloneEntry(value:unknown):RcloneEntry{const e=value as RcloneEntry&{Metadata?:Record<string,unknown>};if(!e||typeof e!=='object'||typeof e.ID!=='string'||!/^[-\w]{1,256}$/.test(e.ID)||typeof e.IsDir!=='boolean'||typeof e.MimeType!=='string'||!Number.isSafeInteger(e.Size)||!Number.isFinite(Date.parse(e.ModTime)))throw new ProviderError('PROVIDER_SOURCE_CHANGED');rclonePath(e.Path);const originalMime=e.Metadata?.['content-type'],format=typeof originalMime==='string'?nativeFormats[originalMime]:undefined;let mime=e.MimeType,name=typeof e.Name==='string'?e.Name:e.Path.split('/').at(-1)!;
 if(!e.IsDir&&e.Size===-1&&format){if(e.MimeType!==nativeExportMimes[format])throw new ProviderError('PROVIDER_SOURCE_CHANGED');mime=originalMime as string;if(name.toLowerCase().endsWith('.'+format))name=name.slice(0,-format.length-1);}
 // Keep only catalogue fields, never provider metadata such as account emails.
 const clean:RcloneEntry={Path:e.Path,Name:name,ID:e.ID,Size:e.Size,ModTime:e.ModTime,IsDir:e.IsDir,MimeType:mime,Hashes:e.Hashes??{}};
 if(mime.startsWith('application/vnd.google-apps.')&&!e.IsDir){if(!rcloneNativeFormat(clean)||e.Size!==-1)throw new ProviderError('SOURCE_SAVE_UNSUPPORTED');return {...clean,Hashes:{}};}if(!e.IsDir&&(e.Size<0||e.Size>4*1024**3||!e.Hashes||!/^[a-f0-9]{32}$/i.test(e.Hashes.md5)))throw new ProviderError('PROVIDER_SOURCE_CHANGED');return clean;}
export function rcloneFingerprint(e:RcloneEntry){return rcloneNativeFormat(e)?JSON.stringify(['rclone-drive-native-v1',e.ID,e.MimeType,e.ModTime,'rclone-cat-v1']):JSON.stringify(['rclone-drive-v1',e.ID,String(e.Size),e.Hashes.md5.toLowerCase(),e.ModTime]);}
export class RcloneClient{
 get hasAmbiguousPaths(){return this.ambiguousPaths.size>0;}
 readonly runtime:RcloneRuntime;private mountId:string;private directories=new Map<string,string>();private ambiguousPaths=new Set<string>();
 constructor(runtime:RcloneRuntime,directories?:Map<string,string>){if(directories)this.directories=new Map(directories);if(!Object.values(runtime).every(v=>typeof v==='string'&&isAbsolute(v)))throw new ProviderError('PROVIDER_CONFIG_CHANGED');this.runtime={...runtime};this.mountId=assertRcloneMounted(runtime.mount);}
 check(){if(assertRcloneMounted(this.runtime.mount)!==this.mountId)throw new ProviderError('PROVIDER_UNAVAILABLE');}
 async command(args:string[],scope:ProviderCheck,timeout=120000):Promise<string>{await scope.check();this.check();if(scope.signal?.aborted)throw new ProviderError('PROVIDER_CANCELLED');try{const stdout=await new Promise<string>((resolve,reject)=>execFile(this.runtime.binary,[...args,'--config',this.runtime.config,'--retries','1','--low-level-retries','2','--contimeout','10s','--timeout','60s'],{encoding:'utf8',maxBuffer:32*1024*1024,timeout,signal:scope.signal,killSignal:'SIGKILL'},(error,stdout)=>error?reject(error):resolve(stdout)));await scope.check();this.check();return stdout;}catch(error){if(error instanceof ProviderError)throw error;throw new ProviderError(scope.signal?.aborted?'PROVIDER_CANCELLED':'PROVIDER_UNAVAILABLE');}}
 async refresh(path:string,scope:ProviderCheck){guardedPath(path,this.ambiguousPaths);await scope.check();this.check();const parent=path.includes('/')?path.slice(0,path.lastIndexOf('/')):'';
  const invoke=async(endpoint:string,input:Record<string,unknown>)=>{const body=JSON.stringify(input);const value=await new Promise<any>((resolve,reject)=>{const req=httpRequest({socketPath:join(dirname(this.runtime.config),'control.sock'),path:endpoint,method:'POST',headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)},signal:scope.signal,timeout:10000},response=>{let text='';response.setEncoding('utf8');response.on('data',part=>{text+=part;if(text.length>65536)req.destroy();});response.once('end',()=>{try{if(response.statusCode!==200)throw Error();resolve(JSON.parse(text));}catch{reject(new Error('Refresh failed'));}});response.once('error',reject);});req.once('timeout',()=>req.destroy(new Error('Refresh timeout')));req.once('error',reject);req.end(body);});await scope.check();this.check();return value;};
  const refresh=async(dir?:string)=>{const value=await invoke('/vfs/refresh',{...(dir?{dir}:{}),recursive:'false'});return value?.result&&typeof value.result==='object'&&Object.keys(value.result).length>0&&Object.values(value.result).every(x=>x==='OK');};
  try{await invoke('/vfs/forget',{file:path});if(await refresh(parent||undefined))return;if(!parent||!await refresh())throw Error('Refresh failed');let prefix='';for(const part of parent.split('/')){prefix+=(prefix?'/':'')+part;if(!await refresh(prefix))throw Error('Refresh failed');}}catch{throw new ProviderError(scope.signal?.aborted?'PROVIDER_CANCELLED':'PROVIDER_UNAVAILABLE');}}
 async list(scope:ProviderCheck){const rows=JSON.parse(await this.command(['lsjson','drive:','--recursive','--hash','--metadata','--drive-export-formats','docx,xlsx,pptx','--drive-skip-shortcuts'],scope));if(!Array.isArray(rows)||rows.length>100000)throw new ProviderError('PROVIDER_EXPORT_LIMIT');const entries=rows.filter(e=>!e?.MimeType?.startsWith('application/vnd.google-apps.')||e.IsDir||rcloneNativeFormat(e)).map(rcloneEntry);
  const {safe,blocked}=catalogue(entries);
  this.ambiguousPaths=new Set(blocked);
  this.directories.clear();
  for(const e of safe){
   if(e.IsDir)this.directories.set(e.Path,e.ID);
   if(e.ShadowedIds)this.ambiguousPaths.add(e.Path);
  }
  if(blocked.size){
   const omitted=entries.length-safe.reduce((count,e)=>count+1+(e.ShadowedIds?.length??0),0);
   console.warn(JSON.stringify({rcloneCatalogueWarning:'AMBIGUOUS_PATHS',paths:blocked.size,omitted,...catalogueDiagnostics(entries,safe,blocked)}));
  }
  return safe;
 }
 async latestFile(path:string,scope:ProviderCheck,exactId?:string){
  rclonePath(path);
  const index=path.lastIndexOf('/'),parent=index<0?'':path.slice(0,index),folder=this.directories.get(parent);
  // A single directory, never a recursive listing. Avoid glob interpretation
  // for names containing rclone pattern characters.
  const name=path.slice(index+1);
  const filter=/^[\p{L}\p{N} _.()-]+$/u.test(name)?['--include','/'+name]:[];
  const rows=JSON.parse(await this.command(['lsjson','drive:'+(folder?'':parent),'--max-depth','1','--hash','--metadata','--drive-export-formats','docx,xlsx,pptx','--drive-skip-shortcuts',...filter,...(folder?['--drive-root-folder-id',folder]:[])],scope));
  const matches=rows.filter((row:RcloneEntry)=>row.Path===path.slice(index+1)).map((row:RcloneEntry)=>rcloneEntry({...row,Path:path}));
  if(exactId){
   const selected=matches.filter((entry:RcloneEntry)=>entry.ID===exactId&&!entry.IsDir);
   if(selected.length!==1)throw new ProviderError('PROVIDER_SOURCE_CHANGED');
   return selected[0] as RcloneEntry;
  }
  const winner=catalogue(matches).safe[0];
  if(!winner||winner.IsDir)throw new ProviderError('PROVIDER_SOURCE_CHANGED');
  return winner;
 }
 async stat(path:string,scope:ProviderCheck){guardedPath(path,this.ambiguousPaths);const index=path.lastIndexOf('/'),parent=index<0?'':path.slice(0,index),folder=this.directories?.get(parent),target=folder?'drive:'+path.slice(index+1):'drive:'+path,flags=folder?['--drive-root-folder-id',folder]:[];const e=JSON.parse(await this.command(['lsjson',target,'--stat','--hash','--metadata','--drive-export-formats','docx,xlsx,pptx',...flags],scope));if(e.IsDir&&typeof e.ID!=='string'){const parts=path.split('/'),name=parts.pop(),parent=parts.join('/'),siblings=JSON.parse(await this.command(['lsjson','drive:'+parent,'--max-depth','1','--hash'],scope));const matches=Array.isArray(siblings)?siblings.filter(x=>x.Name===name&&x.IsDir):[];if(matches.length!==1)throw new ProviderError('PROVIDER_CONFLICT');return rcloneEntry({...matches[0],Path:path});}return rcloneEntry({...e,Path:path});}
 async *exportNative(path:string,maxBytes:number,scope:ProviderCheck):AsyncGenerator<Uint8Array>{guardedPath(path,this.ambiguousPaths);await scope.check();this.check();if(!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>4*1024**3)throw new ProviderError('PROVIDER_EXPORT_LIMIT');const index=path.lastIndexOf('/'),folder=this.directories.get(index<0?'':path.slice(0,index));const child=spawn(this.runtime.binary,['cat','drive:'+(folder?path.slice(index+1):path),...folder?['--drive-root-folder-id',folder]:[],'--config',this.runtime.config,'--drive-export-formats','docx,xlsx,pptx','--retries','1','--low-level-retries','2','--contimeout','10s','--timeout','60s'],{stdio:['ignore','pipe','ignore']});const done=new Promise<{code:number|null;error:boolean}>(resolve=>{child.once('error',()=>resolve({code:null,error:true}));child.once('close',code=>resolve({code,error:false}));});let expired=false,total=0;const stop=()=>child.kill('SIGKILL'),timer=setTimeout(()=>{expired=true;stop();},180000);scope.signal?.addEventListener('abort',stop,{once:true});try{if(scope.signal?.aborted)throw new ProviderError('PROVIDER_CANCELLED');for await(const chunk of child.stdout){await scope.check();this.check();total+=chunk.length;if(total>maxBytes)throw new ProviderError('PROVIDER_EXPORT_LIMIT');yield chunk;}const result=await done;await scope.check();this.check();if(result.code!==0||result.error||expired)throw new ProviderError(scope.signal?.aborted?'PROVIDER_CANCELLED':'PROVIDER_UNAVAILABLE');}finally{clearTimeout(timer);scope.signal?.removeEventListener('abort',stop);child.stdout.destroy();if(child.exitCode===null)stop();await done;}}
 async upload(local:string,path:string,scope:ProviderCheck,createOnly=false){if(!isAbsolute(local))throw new ProviderError('PROVIDER_INVALID_REFERENCE');guardedPath(path,this.ambiguousPaths);const index=path.lastIndexOf('/'),folder=this.directories.get(index<0?'':path.slice(0,index));await this.command(['copyto',local,'drive:'+(folder?path.slice(index+1):path),createOnly?'--immutable':'--ignore-times','--drive-use-trash=true',...folder?['--drive-root-folder-id',folder]:[]],scope,1800000);return (await this.stat(path,scope));}
 async mkdir(path:string,scope:ProviderCheck){guardedPath(path,this.ambiguousPaths);const index=path.lastIndexOf('/'),folder=this.directories.get(index<0?'':path.slice(0,index));await this.command(['mkdir','drive:'+(folder?path.slice(index+1):path),...folder?['--drive-root-folder-id',folder]:[]],scope);const e=await this.stat(path,scope);this.directories.set(path,e.ID);return e;}
}
