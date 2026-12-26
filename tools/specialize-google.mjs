import {existsSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';

/** Operates on a disposable staged src tree; preserve the developer checkout. */
export function specializeGoogle(srcRoot,enabled,transport="api") {
 const root=resolve(srcRoot);
 if(typeof enabled!=='boolean'||!existsSync(join(root,'app.ts')))throw Error('Expected server src root and explicit Google selection');
 if(!['api','rclone'].includes(transport))throw Error('Unknown Google transport');
 if(enabled)return transport==='rclone'?{enabled:true,transport,removed:[]}:specializeApi(root);
 const read=p=>readFileSync(join(root,p),'utf8');
 const write=(p,s)=>writeFileSync(join(root,p),s);
 const replace=(s,a,b)=>{if(!s.includes(a))throw Error('Google specialization source boundary changed: '+a.slice(0,90));return s.replace(a,b);};
 const removed=[];
 const walk=dir=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(dir,e.name)):[join(dir,e.name)]);
 const activity=read('providers/google-activity.ts');
 const lifecycle=read('providers/google-lifecycle-guard.ts').replace("import type {Database} from '../database.ts';",'');
 write('providers/optional-provider-features.ts',activity+'\n'+lifecycle+`\n/** Disabled transport hooks preserve ACL checks while exposing no provider URL or writer. */
export class GoogleOriginals {
 private access:AccessService;
 constructor(db:Database){this.access=new AccessService(db);}
 async describe(user:string,id:string):Promise<{available:false;reason:string}|{available:true;url:string}>{if(!(await this.access.allows(user,id,'read')))throw new DocumentError('NOT_FOUND');return {available:false,reason:'provider_not_installed'};}
}
export function supportsGoogleBinary(..._args:unknown[]){return false;}
export function supportsGoogleMarkdown(..._args:unknown[]){return false;}
export function acknowledgeGoogleMarkdownEcho(..._args:unknown[]){return null;}
export async function queueGoogleStorageExport(db:Database,id:string,_actor:string){
 let parent=((await db.prepare('SELECT parent_id FROM resources WHERE id=?').get(id)) as {parent_id:string|null}).parent_id;
 const seen=new Set<string>();
 for(let depth=0;depth<34;depth++){
  const mount=(await db.prepare('SELECT c.provider FROM provider_mounts m JOIN provider_connections c ON c.id=m.connection_id WHERE m.folder_id IS NOT DISTINCT FROM ?').get(parent)) as {provider:string}|undefined;
  if(mount){if(mount.provider==='google')throw new DocumentError('PROVIDER_CONFIG_CHANGED');return;}
  if(parent===null||seen.has(parent))return;seen.add(parent);parent=((await db.prepare('SELECT parent_id FROM resources WHERE id=?').get(parent)) as {parent_id:string|null}).parent_id;
 }
}
`);
 // Replace only shared metadata/capability consumers; enabled Google files will be removed below.
 const features=['google-grant-sync','google-activity','google-lifecycle-guard','google-markdown-write','google-markdown-conflict-repair','google-storage-export'];
 for(const path of walk(root)){
  if(!path.endsWith('.ts')||path.includes('/providers/google-')||path.endsWith('/providers/credential-vault.ts')||path.endsWith('/providers/worker-main.ts'))continue;
  let s=readFileSync(path,'utf8');
  for(const name of features)s=s.replaceAll('/'+name+'.ts','/optional-provider-features.ts').replaceAll("'./"+name+".ts'","'./optional-provider-features.ts'");
  writeFileSync(path,s);
 }
 let app=read('app.ts');
 app=app.split('\n').filter(line=>!(/import .*Google|import .*registerGoogle/.test(line))&&!/^\s*google(?:Lifecycle|Identities|Imports|Trash|Discovery|Connect)\?:/.test(line)&&!/^\s*if\(options\.google/.test(line)&&!line.includes('registerGoogle')).join('\n');
 app=app.replace(/google(?:Connect|Discovery|Import|Trash|Identity|Lifecycle):!!options\.google\w+/g,match=>match.split(':')[0]+':false').replace(',googleTrash:options.googleTrash','').replace('!!options.googleTrash, !!options.googleIdentities','false, false');
 write('app.ts',app);
 let configured=read('configured-app.ts');
 configured=configured.split('\n').filter(line=>!line.includes("from './providers/google-")&&!line.includes("from './providers/rclone-mount-guard.ts'")).join('\n');
 configured=replace(configured,',google:GoogleConnect|undefined,identities:GoogleIdentities|undefined','');
 configured=replace(configured,';google=new GoogleConnect(database,configs,origin.origin);identities=new GoogleIdentities(database,configs,origin.origin);',';');
 const start=configured.indexOf(',googleConnect:google,googleIdentities:identities,');
 const end=configured.indexOf(',providerConnections:new ProviderConnections',start);
 if(start<0||end<0)throw Error('Configured Google options boundary changed');configured=configured.slice(0,start)+configured.slice(end);
 configured=configured.replace(/if\(process\.env\.YOURWIKI_DRIVE_TRANSPORT==='rclone'\)\{try\{for\(const row of [^\n]+?\}\}/,'');
 configured=configured.split('\n').filter(line=>!line.includes('await identities?.close()')&&!line.includes('await google?.close()')).join('\n');
 write('configured-app.ts',configured);
 let admin=read('administration/routes.ts');
 admin=admin.split('\n').filter(line=>!line.includes("providers/google-")&&!line.includes('if(options.googleTrash)')).join('\n');
 admin=admin.replace(';googleTrash?:GoogleTrashRequests','');
 admin=admin.split('\n').map(line=>{
  if(line.includes("app.post('/api/admin/trash/objects/:kind/:id'"))return " app.post('/api/admin/trash/objects/:kind/:id',(r,p)=>handle(r,p,true,id=>service.trash(id,param(r,'kind'),param(r,'id'),r.body)));";
  if(line.includes("app.post('/api/admin/trash/entries/:id/check'"))return '';
  if(line.includes("app.post('/api/admin/trash/entries/:id/restore'"))return " app.post('/api/admin/trash/entries/:id/restore',(r,p)=>handle(r,p,true,id=>service.restore(id,param(r,'id'))));";
  return line;
 }).join('\n');write('administration/routes.ts',admin);
 let vault=stripRcloneCatalogue(read('providers/credential-vault.ts'));
 vault=vault.split('\n').filter(line=>!line.startsWith('import ')||!(/rclone|google-|GoogleUploadJournal|GoogleAuthPool/.test(line))).join('\n');
 vault=vault.replace('private auth:GoogleAuthPool;','').replace('private ownsAuth=true;','');
 vault=vault.replace(/ constructor\(db:Database,configs:SecretConfigs,options:[^\n]+/,' constructor(db:Database,configs:SecretConfigs){this.db=db;this.configs=configs;}');
 const capability=vault.indexOf(' /** Canonical rclone source capability;');const persist=vault.indexOf(' async persistRefresh(',capability);
 if(capability<0||persist<0)throw Error('Credential capability boundary changed');vault=vault.slice(0,capability)+vault.slice(persist);
 vault=vault.replace('return this.ownsAuth?(await this.auth.close()):(await Promise.resolve());','return;');
 vault=vault.replaceAll('try{const connection:AdapterConnection=',"try{if(row.provider==='google')throw new ProviderError('PROVIDER_UNAVAILABLE');const connection:AdapterConnection=");
 write('providers/credential-vault.ts',vault);
 write('providers/worker-main.ts',`import {isAbsolute} from 'node:path';
import {stat} from 'node:fs/promises';
import {openWorkspaceDatabase} from '../workspace-binding.ts';
import {BlobStore} from '../storage/blobs.ts';
import {loadSecretCodec} from './secret-key.ts';
import {SecretConfigs} from './secret-config.ts';
import {CredentialVault} from './credential-vault.ts';
import {DeliveryWorker} from './delivery-worker.ts';
import {IngressWorker} from './ingress-worker.ts';
import {IngressScheduler} from './ingress-scheduler.ts';
import {ProviderLoop} from './provider-loop.ts';
import {createProviderResolvers} from './provider-resolvers.ts';
const args=process.argv.slice(2);
if(args.length!==3||!args.every(isAbsolute)){console.error('Expected database, storage and secret key paths');process.exitCode=1;}
else try{
 if(!(await stat(args[1])).isDirectory())throw Error('Missing initialized workspace');
 const codec=await loadSecretCodec(args[2]);
 try{const db=await openWorkspaceDatabase(args[0]);try{
  const store=await BlobStore.open(args[1]),vault=new CredentialVault(db,new SecretConfigs(codec)),controller=new AbortController(),stop=()=>controller.abort();
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  try{const resolve=createProviderResolvers(vault),loop=new ProviderLoop(new IngressScheduler(db),new DeliveryWorker(db,store,vault,resolve.outgoing),new IngressWorker(db,store,vault,resolve.incoming));await loop.run(controller.signal);}
  finally{controller.abort();process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);await vault.close();}
 }finally{await db.close();}}finally{codec.close();}
}catch{console.error('Provider worker stopped: workspace initialization or source execution failed.');process.exitCode=1;}
`);
 removed.push(...specializeRclone(root));
 for(const path of walk(root)){
  const p=relative(root,path).replaceAll('\\','/');
  if((p.startsWith('providers/google-')&&!p.endsWith('-schema.ts'))||p.startsWith('providers/rclone-')||p.startsWith('rclone/')&&!p.endsWith('-schema.ts')&&!p.endsWith('/legacy-visibility.ts')||['storage/rclone-originals.ts','storage/rclone-reference.ts','storage/originals-main.ts','storage/original-cache-worker.ts'].includes(p)){
   rmSync(path);removed.push(p);
  }
 }
 return {enabled:false,removed};
}

function files(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(join(dir,e.name)):[join(dir,e.name)]);}
function specializeRclone(root){
 const read=p=>readFileSync(join(root,p),'utf8'),write=(p,s)=>writeFileSync(join(root,p),s),removed=[];

 // Never reinterpret an external-originals workspace as an ordinary local store.
 let blobs=read('storage/blobs.ts');const dynamic=blobs.indexOf("      const {RcloneOriginalStore,originalResolver}=await import('./rclone-originals.ts');");
 if(dynamic<0)throw Error('External originals storage boundary changed');const finish=blobs.indexOf('\n    }catch(error)',dynamic);
 blobs=blobs.slice(0,dynamic)+"      throw Error('STORAGE_PROFILE_UNAVAILABLE');"+blobs.slice(finish);write('storage/blobs.ts',blobs);
 let refs=read('release/backup-references.ts');refs=refs.replace("import {retiredOfficeDigests} from '../storage/originals-main.ts';","function retiredOfficeDigests(..._args:unknown[]):never {throw Error('STORAGE_PROFILE_UNAVAILABLE');}");refs=refs.replace("import {originalMetadataReferences} from '../storage/rclone-originals.ts';","function originalMetadataReferences(..._args:unknown[]):never {throw Error('STORAGE_PROFILE_UNAVAILABLE');}");write('release/backup-references.ts',refs);
 write('office/source-guard.ts',`/** No external transport is installed; ordinary Office status remains local. */
export class OfficeSourceGuard {constructor(..._args:unknown[]){} async check(..._args:unknown[]){throw Error('STORAGE_PROFILE_UNAVAILABLE');} close(){}}
`);
 write('providers/external-mount-disabled.ts',"export function assertRcloneMounted(..._args:unknown[]):never{throw Error('STORAGE_PROFILE_UNAVAILABLE');}\n");
 if(existsSync(join(root,'providers/local-paths.ts'))){let local=read('providers/local-paths.ts');local=local.replace("'./rclone-mount-guard.ts'","'./external-mount-disabled.ts'");write('providers/local-paths.ts',local);}

 for(const path of files(root)){
  const p=relative(root,path).replaceAll('\\','/');
  if(p.startsWith('providers/rclone-')||p.startsWith('rclone/')&&!p.endsWith('-schema.ts')&&!p.endsWith('/legacy-visibility.ts')||['storage/rclone-originals.ts','storage/rclone-reference.ts','storage/originals-main.ts','storage/original-cache-worker.ts'].includes(p)){rmSync(path);removed.push(p);}
 }
 return removed;
}
function specializeApi(root){
 const read=p=>readFileSync(join(root,p),'utf8'),write=(p,s)=>writeFileSync(join(root,p),s);
 let vault=stripRcloneCatalogue(read('providers/credential-vault.ts'));
 vault=vault.split('\n').filter(line=>!line.startsWith('import ')||!line.includes('rclone/')).join('\n');
 const start=vault.indexOf(' /** Canonical rclone source capability;'),end=vault.indexOf(' /** Outgoing-only private receipt capability;',start);
 if(start<0||end<0)throw Error('Credential transport boundary changed');
 vault=vault.slice(0,start)+' async rcloneSource(_connection:AdapterConnection):Promise<null> {this.live();return null;}\n'+vault.slice(end);write('providers/credential-vault.ts',vault);
 let worker=read('providers/worker-main.ts');worker=worker.split('\n').filter(line=>!line.includes('import {OriginalCacheWorker}')&&!line.includes('import {RcloneStorageWorker}')).join('\n');
 const loop=worker.indexOf("const loop=process.env.YOURWIKI_DRIVE_TRANSPORT==='rclone'?"),http=worker.indexOf(':new ProviderLoop(',loop),tasks=worker.indexOf(';const tasks=',http);
 if(loop<0||http<0||tasks<0)throw Error('Provider worker transport boundary changed');
 worker=worker.slice(0,loop)+'const loop='+worker.slice(http+1,tasks)+worker.slice(tasks);
 const workers="[loop,...(process.env.YOURWIKI_DRIVE_TRANSPORT==='rclone'?[new OriginalCacheWorker(args[0],args[1],store)]:[])]";
 if(!worker.includes(workers))throw Error('Provider worker task boundary changed');
 worker=worker.replace(workers,"[loop]");write('providers/worker-main.ts',worker);
 let configured=read('configured-app.ts');configured=configured.split('\n').filter(line=>!line.includes("from './providers/rclone-mount-guard.ts'")).join('\n');
 configured=configured.replace(/\.\.\.\(process\.env\.YOURWIKI_DRIVE_TRANSPORT==='rclone'\?\{\}:\{([^\n]+?)\}\)/,'$1');
 configured=configured.replace(/if\(process\.env\.YOURWIKI_DRIVE_TRANSPORT==='rclone'\)\{try\{for\(const row of [^\n]+?\}\}/,'');write('configured-app.ts',configured);
 let connect=read('providers/google-connect.ts');connect=connect.split('\n').filter(line=>!line.includes("from '../rclone/")).join('\n');
 const branch=connect.indexOf("if(process.env.YOURWIKI_DRIVE_TRANSPORT==='rclone'){"),resume=connect.indexOf('const config=this.configs.decrypt(row.encrypted_config),auth=',branch);
 if(branch<0||resume<0)throw Error('Google connection transport boundary changed');connect=connect.slice(0,branch)+connect.slice(resume);write('providers/google-connect.ts',connect);
 let markdown=read('providers/google-markdown-write.ts');markdown=markdown.split('\n').filter(line=>!line.startsWith('function rcloneWritable(')).join('\n').replace("if(rcloneWritable(fingerprint))return Object.hasOwn(binaryMimes,format);",'').replace("if(rcloneWritable(fingerprint))return formats.includes(format);",'');write('providers/google-markdown-write.ts',markdown);
 return {enabled:true,transport:'api',removed:specializeRclone(root)};
}

function stripRcloneCatalogue(source){
 const start=source.indexOf('/** Zero observation time protects native destinations retained outside the listing. */');
 const end=source.indexOf('/** Worker-only credential boundary.',start);
 if(start<0||end<0)throw Error('Rclone catalogue capability boundary changed');
 return source.slice(0,start)+source.slice(end);
}
