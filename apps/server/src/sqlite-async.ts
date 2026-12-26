import {AsyncLocalStorage} from 'node:async_hooks';
import type Sqlite from 'better-sqlite3';
import type {Database} from './database.ts';
/** Serialize a connection through the complete async callback, including native commits. */
export function asyncSqlite(native:Sqlite.Database):Database {
 const overrides=new Map<PropertyKey,unknown>();
 const context=new AsyncLocalStorage<{active:boolean}>();let tail=Promise.resolve();let serial=0;
 async function locked<T>(action:()=>T|Promise<T>):Promise<T>{
  const own=context.getStore();if(own){if(!own.active)throw Error('Expired SQLite transaction scope');return action();}
  const before=tail;let release!:()=>void;tail=new Promise<void>(resolve=>{release=resolve;});await before;
  const scope={active:true};try{return await context.run(scope,action);}finally{scope.active=false;release();}
 }
 function transaction<T>(action:()=>T,readOnly=false,mode='IMMEDIATE'){
  return locked(async()=>{const nested=native.inTransaction,name='wiki_async_'+(++serial),previous=native.pragma('query_only',{simple:true});
   if(readOnly&&!previous)native.pragma('query_only=ON');
   native.exec(nested?'SAVEPOINT '+name:'BEGIN '+(readOnly?'DEFERRED':mode));
   try{const value=await action();native.exec(nested?'RELEASE SAVEPOINT '+name:'COMMIT');return value;}
   catch(error){try{native.exec(nested?'ROLLBACK TO SAVEPOINT '+name:'ROLLBACK');if(nested)native.exec('RELEASE SAVEPOINT '+name);}catch{}throw error;}
   finally{if(readOnly&&!previous)native.pragma('query_only=OFF');}
  });
 }
 return new Proxy(native,{set(_target,key,value){overrides.set(key,value);return true;},get(target,key){
  if(overrides.has(key))return overrides.get(key);
  if(key==='readSnapshot')return (action:()=>unknown)=>transaction(action,true);
  if(key==='transaction')return (action:(...args:any[])=>unknown)=>{const run=(...args:any[])=>transaction(()=>action(...args));return Object.assign(run,{immediate:run,deferred:(...args:any[])=>transaction(()=>action(...args),false,'DEFERRED'),exclusive:(...args:any[])=>transaction(()=>action(...args),false,'EXCLUSIVE')});};
  if(key==='prepare')return (sql:string)=>{const statement=target.prepare(sql),statementOverrides=new Map<PropertyKey,unknown>();let proxy:any;proxy=new Proxy(statement,{set(_stmt,method,value){statementOverrides.set(method,value);return true;},get(stmt,method){if(statementOverrides.has(method))return statementOverrides.get(method);if(['run','get','all','iterate'].includes(String(method)))return (...args:any[])=>locked(()=>method==='iterate'?Array.from(stmt.iterate(...args)):(stmt as any)[method](...args));if(method==='raw'||method==='pluck')return (...args:any[])=>{(stmt as any)[method](...args);return proxy;};const value=(stmt as any)[method];return typeof value==='function'?value.bind(stmt):value;}});return proxy;};
  if(['exec','pragma','close'].includes(String(key)))return (...args:any[])=>locked(()=>(target as any)[key](...args));
  const value=(target as any)[key];return typeof value==='function'?value.bind(target):value;
 }}) as unknown as Database;
}
