import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import type {Database} from './database.ts';

export function isDatabaseContention(error:unknown):boolean{
 return error instanceof Error&&'code' in error&&typeof error.code==='string'&&/^SQLITE_(?:BUSY|LOCKED)(?:_|$)/.test(error.code);
}
export class DatabaseBusyError extends Error{
 readonly code='SERVER_BUSY';
 constructor(){super('SERVER_BUSY');}
}

/** Only for read-only work or database transactions whose failed attempts fully roll back.
 * An async callback must perform its database transaction before its first await.
 * The shared connection's timeout is restored before awaiting any callback result or retry.
 */
export async function withDatabaseRetry<T>(db:Database,operation:()=>T|Promise<T>,options:{budgetMs?:number;attemptTimeoutMs?:number;retryDelayMs?:number}={}):Promise<T>{
 const {budgetMs=1000,attemptTimeoutMs=10,retryDelayMs=25}=options;
 if(!Number.isSafeInteger(budgetMs)||budgetMs<1||!Number.isSafeInteger(attemptTimeoutMs)||attemptTimeoutMs<0||!Number.isSafeInteger(retryDelayMs)||retryDelayMs<1)throw new TypeError('Invalid database retry options');
 const deadline=performance.now()+budgetMs;
 for(;;){
  try{
   let result:T|Promise<T>;
   const previous=db.pragma('busy_timeout',{simple:true}) as number;
   try{db.pragma('busy_timeout='+Math.min(attemptTimeoutMs,Math.max(0,Math.floor(deadline-performance.now()))));result=operation();}
   finally{db.pragma('busy_timeout='+previous);}
   return await result;
  }catch(error){
   if(!isDatabaseContention(error))throw error;
   const remaining=deadline-performance.now();if(remaining<=0)throw new DatabaseBusyError();
   await delay(Math.min(retryDelayMs,remaining));
   if(performance.now()>=deadline)throw new DatabaseBusyError();
  }
 }
}
