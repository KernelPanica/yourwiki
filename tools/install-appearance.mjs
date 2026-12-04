// Run only in a fresh build tree: SDK materialization intentionally removes unselected variants.
import {existsSync} from 'node:fs';
import {readFile,writeFile,readdir,realpath} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
const args=process.argv.slice(2),option=(name,fallback)=>{const at=args.indexOf(name);return at<0?fallback:args[at+1];};
const root=resolve(option('--root',process.cwd())),scope=option('--scope','all');
if(!['all','web','server'].includes(scope))throw Error('Invalid appearance scope');
const wiki=existsSync(join(root,'apps/server'))||JSON.parse(await readFile(join(root,'apps/web/package.json'),'utf8')).name==='@yourwiki/web',prefix=wiki?'YOURWIKI':'YOURTASK';
const palette=option('--palette',process.env[prefix+'_PALETTE']??process.env.YWS_PALETTE??'olive');
const colorMode=option('--color-mode',process.env[prefix+'_COLOR_MODE']??process.env.YWS_COLOR_MODE??'adaptive');
const bases=wiki?(scope==='web'?['apps/web']:scope==='server'?['apps/server']:['apps/web','apps/server']):[''];
const packages=[...new Set(await Promise.all(bases.map(async base=>realpath(join(root,base,'node_modules/@yourworkspace/tokens')))))];
let profile;
for(const pkg of packages){
 const materializer=join(pkg,'dist/materialize.mjs');
 if(existsSync(materializer)){
  const result=spawnSync(process.execPath,[materializer,'--palette',palette,'--color-mode',colorMode],{stdio:'inherit'});
  if(result.status!==0)throw Error('SDK appearance materialization failed');
 }
 const {installationProfile}=await import(pathToFileURL(join(pkg,'dist/palettes.js')).href);
 if(installationProfile.palette!==palette||installationProfile.colorMode!==colorMode)throw Error('A different appearance is already installed. Start from fresh dependencies.');
 profile=installationProfile;
}
function splitSelectors(text){let depth=0,quote='',start=0;const items=[];for(let i=0;i<text.length;i++){const c=text[i];if(quote){if(c==='\\')i++;else if(c===quote)quote='';continue;}if(c==='\"'||c==="'")quote=c;else if(c==='('||c==='[')depth++;else if(c===')'||c===']')depth--;else if(c===','&&!depth){items.push(text.slice(start,i));start=i+1;}}items.push(text.slice(start));return items;}
const paint=svg=>svg.replace(/var\(--yws-brand-(?:tile|olive)(?:,\s*#[a-f\d]+)?\)/gi,profile.brand.tile).replace(/var\(--yws-brand-(?:foreground|cream)(?:,\s*#[a-f\d]+)?\)/gi,profile.brand.foreground);
async function walk(dir,visit){if(!existsSync(dir))return;for(const item of await readdir(dir,{withFileTypes:true})){const path=join(dir,item.name);if(item.isDirectory())await walk(path,visit);else await visit(path);}}
// Keep only the selected app-specific mode. SDK CSS has already been reduced by its materializer.
export function pruneMode(css,mode){
 if(mode==='adaptive')return css;
 let output='',cursor=0;
 while(cursor<css.length){
  let open=cursor,quote='',comment=false;
  for(;open<css.length;open++){const c=css[open],n=css[open+1];if(comment){if(c==='*'&&n==='/'){comment=false;open++;}continue;}if(quote){if(c==='\\')open++;else if(c===quote)quote='';continue;}if(c==='/'&&n==='*'){comment=true;open++;continue;}if(c==='"'||c==="'")quote=c;else if(c==='{')break;}
  if(open===css.length){output+=css.slice(cursor);break;}
  let end=open+1,depth=1;quote='';comment=false;
  for(;end<css.length&&depth;end++){const c=css[end],n=css[end+1];if(comment){if(c==='*'&&n==='/'){comment=false;end++;}continue;}if(quote){if(c==='\\')end++;else if(c===quote)quote='';continue;}if(c==='/'&&n==='*'){comment=true;end++;continue;}if(c==='"'||c==="'")quote=c;else if(c==='{')depth++;else if(c==='}')depth--;}
  const header=css.slice(cursor,open),body=css.slice(open+1,end-1);
  if(/prefers-color-scheme/i.test(header)){cursor=end;continue;}
  if(header.trim().startsWith('@'))output+=header+'{'+pruneMode(body,mode)+'}';
  else{
   const selectors=splitSelectors(header).flatMap(selector=>{let excluded=false;selector=selector.replace(/:not\(\s*\[data-theme\s*=\s*["']?(dark|light|auto|terminal)["']?\s*\]\s*\)/g,(_match,theme)=>{if(theme===mode)excluded=true;return '';});if(excluded)return [];const themes=[...selector.matchAll(/data-theme\s*=\s*["']?(dark|light|auto|terminal)/g)].map(m=>m[1]);return themes.every(theme=>theme===mode)?[selector]:[];});
   if(selectors.length)output+=selectors.join(',')+'{'+body+'}';
  }
  cursor=end;
 }
 return output.replace(/color-scheme\s*:\s*[^;}]+/g,'color-scheme:'+mode);
}
if(scope!=='server'){
 if(colorMode!=='adaptive'){
  const themeSwitch=join(root,'apps/web/src/components/ThemeSwitcher.tsx');
  if(existsSync(themeSwitch))await writeFile(themeSwitch,'export function ThemeSwitcher(){return null;}\n');
  const account=join(root,'apps/web/src/administration/AccountPreferences.tsx');
  if(existsSync(account))await writeFile(account,(await readFile(account,'utf8')).replace(/\{\/\* installed-theme-control:start \*\/\}[\s\S]*?\{\/\* installed-theme-control:end \*\/\}/,'').replace(/import \{selectedColorMode\} from '@yourworkspace\/tokens\/palettes';\n/,'').replace(/theme!=='terminal'/g,'true').replace(/theme==='terminal'/g,'false'));
  const header=join(root,'apps/web/src/SiteHeader.tsx');
  if(existsSync(header))await writeFile(header,(await readFile(header,'utf8')).replace(/import terminalLogo from [^;]+;\n/,'').replace(/<img className="terminal-brand"[^>]+\/>/,''));
  const icons=join(root,'apps/web/src/UiIcon.tsx');
  if(existsSync(icons))await writeFile(icons,(await readFile(icons,'utf8')).replace(/const terminalGlyphs:[\s\S]*?\n\};/,'').replace(/<span className="ui-icon ui-icon-terminal"[\s\S]*?<\/span>/,''));
 }
 await walk(join(root,'apps/web/src'),async path=>{if(path.endsWith('.css'))await writeFile(path,colorMode!=='adaptive'&&path.endsWith('terminal-theme.css')?':root .ui-icon-terminal,:root .terminal-brand{display:none}':pruneMode(await readFile(path,'utf8'),colorMode));});
 await walk(join(root,'apps/web/public'),async path=>{if(path.endsWith('.svg'))await writeFile(path,paint(await readFile(path,'utf8')));});
 if(wiki){
  for(const file of ['apps/web/src/assets/favicon.svg','wiki/static/wiki/favicon.svg'])if(existsSync(join(root,file)))await writeFile(join(root,file),paint(await readFile(join(root,file),'utf8')));
  const icon=spawnSync('python3',[join(root,'tools/appearance-icons.py'),root,profile.brand.tile,profile.brand.foreground],{stdio:'inherit'});if(icon.status!==0)throw Error('Appearance icon build failed');
 }
}
if(wiki&&scope!=='web')await walk(join(root,'apps/server/src/site-logos'),async path=>{if(path.endsWith('.svg'))await writeFile(path,paint(await readFile(path,'utf8')));});
await writeFile(join(root,'installation-appearance.json'),JSON.stringify(profile,null,2)+'\n');
console.log('Installed appearance:',profile.palette,profile.colorMode,scope);
