import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {buildApp} from '../../apps/server/src/app.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {SecretConfigs} from '../../apps/server/src/providers/secret-config.ts';
import {FernetCodec} from '../../apps/server/src/providers/fernet.ts';
test('YourSpace mode never starts legacy Google registration cleanup, including on a busy database',async()=>{
 const db=(await openDatabase(':memory:')),codec=new FernetCodec(randomBytes(32).toString('base64url')),secrets=new SecretConfigs(codec),callbacks:{fn:(...args:any[])=>any;args:any[]}[]=[];
 let cleanupCalls=0;const original=globalThis.setInterval;
 globalThis.setInterval=((fn:any,delay:any,...args:any[])=>{if(typeof fn==='function'&&delay===60000)callbacks.push({fn,args});return original(fn,delay,...args);}) as typeof setInterval;
 let app:ReturnType<typeof buildApp>|undefined;
 try{
  app=(await buildApp({database:db,contentSecrets:secrets,publicUrl:'https://wiki.test',yourspaceLogin:{issuer:'https://space.test',clientId:'wiki-test',clientSecret:'secret'},googleIdentities:{belongsToDatabase:()=>true,close:async()=>{}},googleRegistration:{belongsToDatabase:()=>true,close:async()=>{},cleanup:()=>{cleanupCalls++;throw Object.assign(new Error('database is locked'),{code:'SQLITE_BUSY'});}}} as any));
  await app.ready();for(const item of callbacks){try{await item.fn(...item.args);}catch{/* Assert the obsolete operation was never called, even if it throws. */}}
  assert.equal(cleanupCalls,0);assert.equal((await app.inject('/api/auth/options')).json().mode,'yourspace');
 }finally{globalThis.setInterval=original;await app?.close();(await db.close());codec.close();}
});
