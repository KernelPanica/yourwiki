// Build-time capability selection; runtime environment never changes the provider.
import {existsSync} from 'node:fs';
import {readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {resolve,join} from 'node:path';
const args=process.argv.slice(2),option=(name,fallback)=>{const at=args.indexOf(name);return at<0?fallback:args[at+1];};
const root=resolve(option('--root',process.cwd())),wiki=existsSync(join(root,'apps/server')),prefix=wiki?'YOURWIKI':'YOURTASK';
const type=option('--type',process.env[prefix+'_CACHE_TYPE']??process.env.YWS_CACHE_TYPE??'integrated');
if(!['integrated','redis'].includes(type))throw Error('YWS_CACHE_TYPE must be integrated or redis.');
const base=wiki?'apps/server':'',pkg=await realpath(join(root,base,'node_modules/@yourworkspace/cache')),entry=type==='redis'?'redis-compatible':'integrated',other=type==='redis'?'integrated':'redis-compatible';
if(!existsSync(join(pkg,'dist',entry+'.js')))throw Error('Requested cache provider is absent; start from fresh dependencies.');
for(const suffix of ['.js','.d.ts'])await rm(join(pkg,'dist',other+suffix),{force:true});
const manifest=JSON.parse(await readFile(join(pkg,'package.json'),'utf8'));
manifest.exports={'.':{types:'./dist/'+entry+'.d.ts',default:'./dist/'+entry+'.js'},['./'+entry]:{types:'./dist/'+entry+'.d.ts',default:'./dist/'+entry+'.js'},'./public-cache':{types:'./dist/public-cache.d.ts',default:'./dist/public-cache.js'}};
delete manifest.scripts;if(type==='integrated'){delete manifest.peerDependencies;delete manifest.peerDependenciesMeta;}
await writeFile(join(pkg,'package.json'),JSON.stringify(manifest,null,2)+'\n');
await writeFile(join(pkg,'README.md'),'# Installed cache\n\nProvider: '+type+'. Selected at build time.\n');
const source=join(root,wiki?'apps/server/src/cache/installed-cache.ts':'apps/api/src/cache/installed-cache.ts');
await writeFile(source,'export {createCache} from "@yourworkspace/cache/'+entry+'";\nexport type {Cache} from "@yourworkspace/cache/'+entry+'";\nexport const cacheType="'+type+'" as const;\n');
await writeFile(join(root,'installation-cache.json'),JSON.stringify({type},null,2)+'\n');
console.log('Installed cache provider:',type);
