// Run only in a fresh build tree: SDK materialization intentionally removes unselected variants.
import {existsSync} from 'node:fs';
import {readFile,writeFile,readdir,realpath} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {apiKeyPaletteModule,compileInstallationCss} from './sdk-compile-css.mjs';
const args=process.argv.slice(2),option=(name,fallback)=>{const at=args.indexOf(name);return at<0?fallback:args[at+1];};
const root=resolve(option('--root',process.cwd())),scope=option('--scope','all');
if(!['all','web','server'].includes(scope))throw Error('Invalid appearance scope');
const wiki=existsSync(join(root,'apps/server'))||JSON.parse(await readFile(join(root,'apps/web/package.json'),'utf8')).name==='@yourwiki/web',prefix=wiki?'YOURWIKI':'YOURTASK';
const palette=option('--palette',process.env[prefix+'_PALETTE']??process.env.YWS_PALETTE??'olive');
const colorMode=option('--color-mode',process.env[prefix+'_COLOR_MODE']??process.env.YWS_COLOR_MODE??'adaptive');
const bases=wiki?(scope==='web'?['apps/web']:scope==='server'?['apps/server']:['apps/web','apps/server']):[''];
const packages=[...new Set(await (async()=>{const out=[];for(const value of bases)out.push(await (async base=>(await realpath(join(root,base,'node_modules/@yourworkspace/tokens'))))(value));return out;})())];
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
const paint=svg=>svg.replace(/var\(--yws-brand-(?:tile|olive)(?:,\s*#[a-f\d]+)?\)/gi,profile.brand.tile).replace(/var\(--yws-brand-(?:foreground|cream)(?:,\s*#[a-f\d]+)?\)/gi,profile.brand.foreground);
async function walk(dir,visit){if(!existsSync(dir))return;for(const item of await readdir(dir,{withFileTypes:true})){const path=join(dir,item.name);if(item.isDirectory())await walk(path,visit);else await visit(path);}}
const apiRoot=join(root,wiki?'apps/server/src':'apps/api/src');
if(scope!=='web'&&existsSync(apiRoot)){
 const tokenStyles=await readFile(join(packages.at(-1),'dist/styles.css'),'utf8');
 const terminalStyles=wiki&&profile.colorMode==='adaptive'
  ? await readFile(join(root,'apps/web/src/terminal-theme.css'),'utf8') : undefined;
 await writeFile(join(apiRoot,'api-key-palette.ts'),apiKeyPaletteModule(tokenStyles,profile.colorMode,terminalStyles));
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
 await walk(join(root,'apps/web/src'),async path=>{if(path.endsWith('.css'))await writeFile(path,colorMode!=='adaptive'&&path.endsWith('terminal-theme.css')?':root .ui-icon-terminal,:root .terminal-brand{display:none}':compileInstallationCss(await readFile(path,'utf8'),profile.colorMode));});
 await walk(join(root,'apps/web/public'),async path=>{if(path.endsWith('.svg'))await writeFile(path,paint(await readFile(path,'utf8')));});
 if(wiki){
  for(const file of ['apps/web/src/assets/favicon.svg','wiki/static/wiki/favicon.svg'])if(existsSync(join(root,file)))await writeFile(join(root,file),paint(await readFile(join(root,file),'utf8')));
  const icon=spawnSync(process.execPath,[join(root,'tools/appearance-icons.mjs'),root,profile.brand.tile,profile.brand.foreground],{stdio:'inherit'});if(icon.status!==0)throw Error('Appearance icon build failed');
 }
}
if(wiki&&scope!=='web')await walk(join(root,'apps/server/src/site-logos'),async path=>{if(path.endsWith('.svg'))await writeFile(path,paint(await readFile(path,'utf8')));});
await writeFile(join(root,'installation-appearance.json'),JSON.stringify(profile,null,2)+'\n');
console.log('Installed appearance:',profile.palette,profile.colorMode,scope);
