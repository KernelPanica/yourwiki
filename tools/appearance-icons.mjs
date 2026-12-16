// Assemble PNG-backed ICO frames from the product's SVG, then remap the Apple icon's original palette.
import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
const [root,tile,foreground]=process.argv.slice(2);
function rgb(hex) {
  if (!/^#[a-f\d]{6}$/i.test(hex)) throw new Error('Expected a six-digit RGB color');
  return Buffer.from(hex.slice(1),'hex');
}
const background=rgb(tile), ink=rgb(foreground);
for (const [source,sizes] of [['apps/web/src/assets/favicon.svg',[16,32]],['wiki/static/wiki/favicon.svg',[16,32,48]]]) {
  const svg=resolve(root,source);
  if (!existsSync(svg)) continue;
  const header=Buffer.alloc(6+16*sizes.length);
  header.writeUInt16LE(1,2);
  header.writeUInt16LE(sizes.length,4);
  let offset=header.length;
  const frames=sizes.map((size,index)=>{
    const png=execFileSync('rsvg-convert',['-w',String(size),'-h',String(size),svg]);
    const entry=6+index*16;
    header[entry]=size;
    header[entry+1]=size;
    header.writeUInt16LE(1,entry+4);
    header.writeUInt16LE(32,entry+6);
    header.writeUInt32LE(png.length,entry+8);
    header.writeUInt32LE(offset,entry+12);
    offset+=png.length;
    return png;
  });
  writeFileSync(svg.replace(/\.svg$/,'.ico'),Buffer.concat([header,...frames]));
}
const apple=resolve(root,'wiki/static/wiki/apple-touch-icon.png');
if (existsSync(apple)) {
  const header=readFileSync(apple);
  const width=header.readUInt32BE(16),height=header.readUInt32BE(20);
  const pixels=execFileSync('convert',[apple,'-alpha','on','-colorspace','sRGB','-depth','8','rgba:-'],{maxBuffer:width*height*4+65536});
  if (pixels.length!==width*height*4) throw new Error('Unexpected Apple icon pixel count');
  const from=[86,84,73],axis=[169,167,171];
  const norm=axis.reduce((sum,c)=>sum+c*c,0);
  for (let i=0;i<pixels.length;i+=4) {
    const t=Math.max(0,Math.min(1,axis.reduce((sum,c,k)=>sum+(pixels[i+k]-from[k])*c,0)/norm));
    for (let k=0;k<3;k++) pixels[i+k]=Math.round(background[k]+t*(ink[k]-background[k]));
  }
  const png=execFileSync('convert',['-size',width+'x'+height,'-depth','8','rgba:-','png32:-'],{input:pixels});
  writeFileSync(apple,png);
}
