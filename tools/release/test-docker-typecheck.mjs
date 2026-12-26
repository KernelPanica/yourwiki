import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cp,mkdtemp,mkdir,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../',import.meta.url));
const docker=await readFile(join(root,'Dockerfile'),'utf8');
const packageJson=JSON.parse(await readFile(join(root,'apps/server/package.json'),'utf8'));
assert(packageJson.scripts.typecheck.includes('tsconfig.tools.json'),'CI must retain tools typechecking');
assert(!docker.includes('RUN npm --prefix apps/server run typecheck'),'Docker must not invoke checks for uncopied tooling');
const configCommand=docker.match(/^RUN node -e "(const fs=require\('node:fs'\);const path='apps\/server\/tsconfig.json';[^\n]+)"$/m)?.[1];
assert(configCommand,'Docker source-only config command missing');
assert(docker.includes('RUN cd apps/server && ./node_modules/.bin/tsc --noEmit'));
const stage=await mkdtemp(join(tmpdir(),'wiki-docker-typecheck-'));
try {
 const server=join(stage,'apps/server');
 await mkdir(server,{recursive:true});
 for(const path of ['apps/server/src','apps/server/vendor','apps/server/tsconfig.json','apps/server/package.json','apps/shared/raster-image.ts','apps/shared/package.json']){
  await mkdir(join(stage,path,'..'),{recursive:true});
  await cp(join(root,path),join(stage,path),{recursive:true});
 }
 await symlink(join(root,'apps/server/node_modules'),join(server,'node_modules'),'dir');
 await writeFile(join(server,'src/docker-excluded.test.ts'),'const invalid: number = "excluded test fixture";');
 assert(!await readFile(join(server,'tsconfig.tools.json'),'utf8').then(()=>true,()=>false));
 execFileSync(process.execPath,['-e',configCommand],{cwd:stage});
 const config=JSON.parse(await readFile(join(server,'tsconfig.json'),'utf8'));
 assert.deepEqual(config.include,['src/**/*.ts']);
 assert.deepEqual(config.exclude,['src/**/*.test.ts']);
 const tsc=join(server,'node_modules/.bin/tsc');
 execFileSync(tsc,['--noEmit','--pretty','false'],{cwd:server,stdio:'pipe'});
 await writeFile(join(server,'src/docker-included.ts'),'const invalid: number = "included source fixture";');
 assert.throws(()=>execFileSync(tsc,['--noEmit','--pretty','false'],{cwd:server,stdio:'pipe'}),error=>error.status!==0&&String(error.stdout).includes('docker-included.ts'));
 console.log('Docker staged source check passes without tools config, excludes tests, and rejects source errors');
} finally {await rm(stage,{recursive:true,force:true});}
