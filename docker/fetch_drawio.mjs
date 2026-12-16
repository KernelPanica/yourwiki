// Install the pinned client assets. Optional argument: an already downloaded draw.war.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createReadStream,createWriteStream} from 'node:fs';
import {appendFile,mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pipeline} from 'node:stream/promises';

const version='31.4.5';
const checksum='6ee1ce19242bbabf348c52e41e1fe17057d57236e731acf48d7a3710ca50c375';
const temporary=await mkdtemp(join(tmpdir(),'yourwiki-drawio-'));
try {
  const archive=process.argv[2] ? resolve(process.argv[2]) : join(temporary,'draw.war');
  if (!process.argv[2]) {
    const response=await fetch('https://github.com/jgraph/drawio/releases/download/v'+version+'/draw.war');
    if (!response.ok || !response.body) throw new Error('draw.io download failed: HTTP '+response.status);
    await pipeline(response.body,createWriteStream(archive,{flags:'wx'}));
  }
  const hash=createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (hash.digest('hex')!==checksum) throw new Error('draw.io checksum mismatch');
  const target=resolve('wiki/static/drawio');
  await mkdir(target,{recursive:true});
  // The trusted upstream WAR includes Java server components, which the client never uses.
  execFileSync('unzip',['-oq',archive,'-x','WEB-INF/*','META-INF/*','-d',target],{stdio:'inherit'});
  await appendFile(join(target,'js/PostConfig.js'),'\nwindow.DRAWIO_CONFIG = {defaultFonts:["Arial","Georgia","Verdana"]};\n\nApp.initPluginCallback(); Draw.loadPlugin(function(ui) { window.yourwikiEditor = ui; });\n');
  console.log('Installed draw.io '+version);
} finally {
  await rm(temporary,{recursive:true,force:true});
}
