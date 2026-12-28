import {storageSelection,storageUI} from './storage-profile.mjs';
import {installationProfile} from '@yourworkspace/tokens/palettes';
import {retainPreviousAssets,publishBuild,recoverBuild} from './build-output.mjs';
import {mermaidCsp} from './mermaid-csp.mjs';
import { build } from 'esbuild';
import { readFile,writeFile,mkdir,rename,copyFile,readdir,mkdtemp,rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename,resolve,dirname,extname } from 'node:path';
import { gzipSync,brotliCompressSync,constants } from 'node:zlib';
import {modulePreloads} from './module-preloads.ts';
const root=resolve(import.meta.dirname),target=resolve(root,'dist');
const installedStorage = storageSelection(process.env.YOURWIKI_STORAGE_PROVIDERS);
await recoverBuild(target);
const dist=await mkdtemp(resolve(root,'.dist-build-')),outdir=basename(dist)+'/assets';
try{
await mkdir(resolve(dist,'assets'),{recursive:true});
const pdfRoot=resolve(root,'node_modules/pdfjs-dist'),pdfFiles=[];
for(const dir of ['cmaps','standard_fonts','wasm','web/images'])for(const entry of await readdir(resolve(pdfRoot,dir),{withFileTypes:true}))if(entry.isFile())pdfFiles.push({name:dir.replace('web/','')+'/'+entry.name,content:await readFile(resolve(pdfRoot,dir,entry.name))});
pdfFiles.push({name:'pdf.worker.mjs',content:await readFile(resolve(pdfRoot,'build/pdf.worker.mjs'))});
pdfFiles.sort((a,b)=>a.name.localeCompare(b.name));
const hash=createHash('sha256');for(const item of pdfFiles)hash.update(item.name).update(item.content);
const pdfDirectory='pdf-'+hash.digest('hex').slice(0,16);
const pdfCss=await build({absWorkingDir:root,entryPoints:['src/pdf-workspace.css'],outdir,bundle:true,minify:true,metafile:true,entryNames:'[name]-[hash]',loader:{'.svg':'dataurl','.gif':'dataurl','.png':'dataurl'}});
const pdfStyle=Object.keys(pdfCss.metafile.outputs).find(name=>name.endsWith('.css'));
if(!pdfStyle)throw new Error('Missing PDF styles');
const archiveWorker=await build({absWorkingDir:root,entryPoints:['src/archive-hash-worker.ts'],outdir,bundle:true,minify:true,format:'esm',target:'es2022',metafile:true,entryNames:'archive-hash-[hash]'});
const archiveWorkerPath=Object.keys(archiveWorker.metafile.outputs).find(name=>name.endsWith('.js'));
if(!archiveWorkerPath)throw new Error('Missing archive hash worker');
function taskOrigin(name) {
 const origin=process.env[name]?.trim() || '';
 if(origin && (!origin.startsWith('https://') || new URL(origin).origin!==origin)) {
  throw new Error(name+' must be an exact HTTPS origin without a trailing slash');
 }
 return origin;
}
const previousTaskOrigin=taskOrigin('YOURWIKI_PREVIOUS_TASK_ORIGIN');
const currentTaskOrigin=taskOrigin('YOURWIKI_CURRENT_TASK_ORIGIN');
if(Boolean(previousTaskOrigin)!==Boolean(currentTaskOrigin)) {
 throw new Error('Configure both Task migration origins or leave both empty');
}
const result=await build({absWorkingDir:root,entryPoints:['src/main.tsx'],plugins:[mermaidCsp,storageUI(installedStorage)],outdir,bundle:true,minify:true,splitting:true,format:'esm',target:'es2022',jsx:'automatic',metafile:true,entryNames:'[name]-[hash]',chunkNames:'chunk-[hash]',assetNames:'[name]-[hash]',publicPath:'/assets',loader:{'.woff2':'file','.woff':'file','.ttf':'file','.svg':'dataurl','.gif':'dataurl','.png':'file'},define:{'process.env.NODE_ENV':'"production"',__YOURWIKI_PREVIOUS_TASK_ORIGIN__:JSON.stringify(previousTaskOrigin),__YOURWIKI_CURRENT_TASK_ORIGIN__:JSON.stringify(currentTaskOrigin),__GOOGLE_STORAGE__:String(installedStorage.includes('google')),__PDF_ASSET_BASE__:JSON.stringify('/assets/'+pdfDirectory+'/'),__PDF_STYLESHEET__:JSON.stringify('/assets/'+basename(pdfStyle)),__ARCHIVE_HASH_WORKER__:JSON.stringify('/assets/'+basename(archiveWorkerPath))}});
Object.assign(result.metafile.outputs,pdfCss.metafile.outputs,archiveWorker.metafile.outputs);
const assets={};
let script='',css='',font='';
for(const [name,meta] of Object.entries(result.metafile.outputs)) {
  const file=basename(name),content=await readFile(resolve(root,name));
  const type=file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.png')?'image/png':file.endsWith('.ttf')?'font/ttf':file.endsWith('.woff')?'font/woff':'font/woff2';
  const gzip=gzipSync(content),br=brotliCompressSync(content,{params:{[constants.BROTLI_PARAM_QUALITY]:9}});
  await writeFile(resolve(dist,'assets',file+'.gz'),gzip);await writeFile(resolve(dist,'assets',file+'.br'),br);
  assets[file]={type,size:content.length,gzipSize:gzip.length,brSize:br.length};
  if(meta.entryPoint==='src/main.tsx')script=file;
  if(file.startsWith('main-')&&file.endsWith('.css'))css=file;
  if(file.startsWith('IBMPlexSans-Latin')&&file.endsWith('.woff2'))font=file;
}
for(const item of pdfFiles){
 const name=pdfDirectory+'/'+item.name,path=resolve(dist,'assets',name),type={'.mjs':'text/javascript','.wasm':'application/wasm','.ttf':'font/ttf','.otf':'font/otf','.svg':'image/svg+xml','.png':'image/png','.gif':'image/gif'}[extname(item.name)]??'application/octet-stream';
 const gzip=gzipSync(item.content),br=brotliCompressSync(item.content);
 await mkdir(dirname(path),{recursive:true});await writeFile(path,item.content);await writeFile(path+'.gz',gzip);await writeFile(path+'.br',br);
 assets[name]={type,size:item.content.length,gzipSize:gzip.length,brSize:br.length};
}
const favicon={};
for(const extension of ['svg','ico']){
 const content=await readFile(resolve(root,'src/assets/favicon.'+extension)),name='favicon-'+createHash('sha256').update(content).digest('hex').slice(0,16)+'.'+extension,gzip=gzipSync(content),br=brotliCompressSync(content);
 await writeFile(resolve(dist,'assets',name),content);await writeFile(resolve(dist,'assets',name+'.gz'),gzip);await writeFile(resolve(dist,'assets',name+'.br'),br);
 assets[name]={type:extension==='svg'?'image/svg+xml':'image/x-icon',size:content.length,gzipSize:gzip.length,brSize:br.length};favicon[extension]=name;
}
if(!script||!css||!font)throw new Error('Incomplete web build');
const mainOutput=Object.entries(result.metafile.outputs).find(([name,meta])=>meta.entryPoint==='src/main.tsx'&&name.endsWith('.js'))?.[0];
if(!mainOutput)throw new Error('Missing main module output');
const preloads=modulePreloads(result.metafile.outputs,mainOutput).map(name=>`<link rel="modulepreload" href="/assets/${name}">`).join('');
const html=`<!doctype html><html lang="en" data-yws-palette="${installationProfile.palette}" data-yws-color-mode="${installationProfile.colorMode}" data-theme="${installationProfile.colorMode==='adaptive'?'auto':installationProfile.colorMode}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#FFFBF4"><title>Yourwiki</title><link rel="icon" type="image/svg+xml" href="/assets/${favicon.svg}"><link rel="alternate icon" type="image/x-icon" href="/assets/${favicon.ico}"><link rel="preload" href="/assets/${font}" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/assets/${css}">${preloads}<script type="module" src="/assets/${script}"></script></head><body><div id="root"></div><noscript>Enable JavaScript to open Yourwiki.</noscript></body></html>`;
const previousStorage = JSON.parse(await readFile(resolve(target,'storage-profile.json'),'utf8').catch(()=> 'null'));
const previousAppearance = JSON.parse(await readFile(resolve(target,'appearance-profile.json'),'utf8').catch(()=> 'null'));
const appearance = {palette:installationProfile.palette,colorMode:installationProfile.colorMode};
const retained = JSON.stringify(previousStorage) === JSON.stringify(installedStorage) && JSON.stringify(previousAppearance) === JSON.stringify(appearance)
  ? await retainPreviousAssets(target,dist,assets) : assets;
await writeFile(resolve(dist,'appearance-profile.json'),JSON.stringify(appearance));
await writeFile(resolve(dist,'storage-profile.json'),JSON.stringify(installedStorage));
await writeFile(resolve(dist,'manifest.json.next'),JSON.stringify({assets:retained,currentAssets:assets,script,css,font,favicon,appearance},null,2));
await rename(resolve(dist,'manifest.json.next'),resolve(dist,'manifest.json'));
await writeFile(resolve(dist,'index.html.next'),html);await rename(resolve(dist,'index.html.next'),resolve(dist,'index.html'));
await mkdir(resolve(dist,'licenses'),{recursive:true});
for(const [source,target] of [['src/assets/fonts/IBMPlexSans-OFL.txt','IBMPlexSans-OFL.txt'],['node_modules/@yourworkspace/tokens/dist/fonts/raleway-OFL.txt','raleway-OFL.txt'],['../../wiki/static/wiki/fonts/JetBrainsMono-OFL.txt','JetBrainsMono-OFL.txt'],['node_modules/react/LICENSE','React-LICENSE.txt'],['node_modules/react-dom/LICENSE','ReactDOM-LICENSE.txt'],['node_modules/pdfjs-dist/LICENSE','PDFjs-LICENSE.txt'],['node_modules/@codemirror/state/LICENSE','CodeMirror-LICENSE.txt'],['node_modules/mermaid/LICENSE','Mermaid-LICENSE.txt'],['node_modules/katex/LICENSE','KaTeX-LICENSE.txt'],['node_modules/dompurify/LICENSE','DOMPurify-LICENSE.txt'],['node_modules/dompurify/LICENSE-MPL','DOMPurify-LICENSE-MPL.txt'],['node_modules/diff/LICENSE','Diff-LICENSE.txt']])await copyFile(resolve(root,source),resolve(dist,'licenses',target));
console.log(JSON.stringify({script,css,font,assets:Object.fromEntries(Object.entries(assets).filter(([name])=>Object.keys(result.metafile.outputs).some(path=>basename(path)===name)))},null,2));

await publishBuild(dist,target);
}finally{await rm(dist,{recursive:true,force:true});}
