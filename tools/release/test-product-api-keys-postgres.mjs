// Starts only a disposable PostgreSQL16 fixture; no existing database is used.
import {execFileSync} from 'node:child_process';
const name='wiki-api-keys-pg-'+process.pid;
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
try{
 docker('run','--pull','never','--rm','-d','--name',name,'-p','127.0.0.1::5432','-e','POSTGRES_PASSWORD=IntegrationPassword123','postgres:16');
 for(let i=0;i<60;i++){try{docker('exec',name,'pg_isready','-U','postgres');break;}catch{if(i===59)throw new Error('PostgreSQL fixture unavailable');await new Promise(r=>setTimeout(r,200));}}
 const port=docker('port',name,'5432/tcp').split(':').at(-1);
 execFileSync(process.execPath,['tools/release/product-api-keys.test.ts'],{stdio:'inherit',env:{...process.env,YOURWIKI_API_KEYS_POSTGRES_URL:`postgres://postgres:IntegrationPassword123@127.0.0.1:${port}/postgres`}});
}finally{try{docker('rm','-fv',name);}catch{}}
