import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,copyFileSync,mkdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const variants=dirname(fileURLToPath(import.meta.url));
const root=resolve(variants,'../..');
const product=JSON.parse(readFileSync(join(variants,'standalone.json'),'utf8')).product;
const cases={
 yourtask:{file:'deploy/standalone/compose.yaml',service:'yourtask',key:'YOURTASK_AUTH_PROVIDER',values:['external','yourspace']},
 yourwiki:{file:'deploy/standalone/compose.yaml',service:'web',key:'YOURWIKI_AUTH_MODE',values:['oidc','yourspace']},
 yourdash:{file:'deploy/compose.standalone.yaml',service:'yourdash',key:'OIDC_ISSUER',values:['https://external.example','https://integrated.example']},
};
test('standalone Compose passes the selected authentication provider and image',t=>{
 if(spawnSync('docker',['compose','version']).status!==0){t.skip('Docker Compose unavailable');return;}
 const config=cases[product];assert.ok(config,'known product');
 const temp=mkdtempSync(join(tmpdir(),'yws-auth-choice-'));t.after(()=>rmSync(temp,{recursive:true,force:true}));
 const primary=join(temp,config.file),overlay=join(temp,'deploy/release-variants/standalone.compose.yaml');
 mkdirSync(dirname(primary),{recursive:true});mkdirSync(dirname(overlay),{recursive:true});
 copyFileSync(join(root,config.file),primary);copyFileSync(join(variants,'standalone.compose.yaml'),overlay);
 for(const value of config.values){
  const env=`YWS_IMAGE_REF=example.invalid/local:auth-test\nYOURTASK_IMAGE=example.invalid/local:auth-test\nYOURWIKI_IMAGE=example.invalid/local:auth-test\n${config.key}=${value}\n`;
  writeFileSync(join(temp,'.env'),env);writeFileSync(join(dirname(primary),'.env'),env);writeFileSync(join(dirname(primary),'runtime.env'),env);
  const result=spawnSync('docker',['compose','--env-file',join(temp,'.env'),'-f',primary,'-f',overlay,'config','--format','json'],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);const service=JSON.parse(result.stdout).services[config.service];
  assert.equal(service.environment[config.key],value);assert.equal(service.image,'example.invalid/local:auth-test');
 }
});
