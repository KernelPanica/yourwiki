// Download private Core Fonts only after explicit acceptance of the upstream EULA.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';

const license='https://corefonts.sourceforge.net/eula.htm';
const packages={
  'impact32.exe':['6061ef3b7401d9642f5dfdb5f2b376aa14663f6275e60a51207ad4facf2fccfb',{
    'Impact.TTF':'00f1fc230ac99f9b97ba1a7c214eb5b909a78660cb3826fca7d64c3af5a14848'}],
  'times32.exe':['db56595ec6ef5d3de5c24994f001f03b2a13e37cee27bc25c58f6f43e8f807ab',{
    'Times.TTF':'4e98adeff8ccc8ef4e3ece8d4547e288ff85fdc9c7ca711a4599c234874bbe86',
    'Timesbd.TTF':'4357b63cef20c01661a53c5dae70ffd20cb4765503aaed6d38b17a57c5a90bff',
    'Timesi.TTF':'c25ae529b4cecdbca148b6ccb862ee0abad770af8b1fd29c8dba619d1b8da78a',
    'Timesbi.TTF':'192e1b0d18e90334e999a99f8c32808d6a2e74b3698b8cd90c943c2249a46549'}],
};
function verify(data,checksum,name){
  if(createHash('sha256').update(data).digest('hex')!==checksum) throw new Error('Checksum mismatch: '+name);
}
async function download(url){
  const res=await fetch(url,{signal:AbortSignal.timeout(45000)});
  if(!res.ok) throw new Error('Core Fonts download failed: HTTP '+res.status);
  return Buffer.from(await res.arrayBuffer());
}
export async function installFonts(impactOnly=false){
  const {values}=parseArgs({options:{
    'accept-eula':{type:'boolean'},directory:{type:'string',default:'instance/office-fonts'},
    ...(!impactOnly?{'active-directory':{type:'string',default:'instance/office-active-fonts'}}:{}),
  }});
  if(!values['accept-eula']) throw new Error('Read '+license+' and pass --accept-eula.');
  const directory=resolve(values.directory),downloads=join(dirname(directory),'font-downloads');
  const targets=impactOnly?[directory]:[directory,resolve(values['active-directory'])];
  for(const path of [...targets,downloads])await mkdir(path,{recursive:true});
  for(const [name,[checksum,fonts]] of Object.entries(packages)){
    if(impactOnly && name!=='impact32.exe')continue;
    const archive=join(downloads,name);
    let data;
    try{data=await readFile(archive);}catch(error){if(error.code!=='ENOENT')throw error;}
    data??=await download('https://downloads.sourceforge.net/corefonts/'+name);
    verify(data,checksum,name);
    await writeFile(archive,data);
    const tmp=await mkdtemp(join(tmpdir(),'yourwiki-corefonts-'));
    try{
      execFileSync('cabextract',['-q','-d',tmp,archive],{stdio:'inherit'});
      for(const [filename,hash] of Object.entries(fonts)){
        const binary=await readFile(join(tmp,filename));verify(binary,hash,filename);
        for(const target of targets)await writeFile(join(target,filename),binary);
      }
    }finally{await rm(tmp,{recursive:true,force:true});}
  }
  if(impactOnly)await writeFile(join(downloads,'EULA.html'),await download(license));
  console.log('Private document fonts installed. Restart Collabora after saving active documents.');
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await installFonts();
