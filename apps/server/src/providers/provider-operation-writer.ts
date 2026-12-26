import type Sqlite from 'better-sqlite3';
type Database=Sqlite.Database;

/** SQLite has no deferred triggers: flush queued projections just before the outer writer commits. */
export function installProviderOperationWriter(db:Database):Database{
 const originalTransaction=db.transaction.bind(db),originalPrepare=db.prepare.bind(db),originalExec=db.exec.bind(db);
 let pending:{all():unknown[]}|undefined,capture:{run(documentId:string):unknown}|undefined;
 function flush(){
  if(!pending){if(!originalPrepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='provider_operation_pending'").get())return;pending=originalPrepare('SELECT document_id FROM provider_operation_pending ORDER BY document_id');capture=originalPrepare('INSERT INTO provider_operation_capture_requests(document_id) VALUES(?)');}
  for(const row of pending.all() as {document_id:string}[])capture!.run(row.document_id);
 }
 db.function('provider_operation_deferred',()=>db.inTransaction?1:0);
 const writable=db as any;
 writable.transaction=(action:(...args:any[])=>any)=>{
  let outer=false;
  const native=originalTransaction(function(this:unknown,...args:any[]){const value=action.apply(this,args);if(outer)flush();return value;});
  const call=(mode:'deferred'|'immediate'|'exclusive',args:any[],receiver:unknown)=>{const saved=outer;outer=!db.inTransaction;try{return native[mode].apply(receiver,args);}finally{outer=saved;}};
  const wrapped=function(this:unknown,...args:any[]){return call('deferred',args,this);};
  const deferred=function(this:unknown,...args:any[]){return call('deferred',args,this);},immediate=function(this:unknown,...args:any[]){return call('immediate',args,this);},exclusive=function(this:unknown,...args:any[]){return call('exclusive',args,this);};
  for(const entry of [wrapped,deferred,immediate,exclusive])Object.assign(entry,{default:wrapped,deferred,immediate,exclusive,database:db});
  return wrapped;
 };
 writable.prepare=(sql:string)=>{
  const statement=originalPrepare(sql);
  if(statement.readonly)return statement;
  for(const method of ['run','get','all'] as const){
   const native=statement[method].bind(statement) as (...args:any[])=>any;
   (statement as any)[method]=(...args:any[])=>{
    if(db.inTransaction)return native(...args);
    return originalTransaction(()=>{const value=native(...args);flush();return value;})();
   };
  }
  return statement;
 };
 writable.exec=(sql:string)=>{
  if(db.inTransaction&&/^\s*(?:COMMIT|END)(?:\s+TRANSACTION)?\s*;?\s*$/i.test(sql))flush();
  return originalExec(sql);
 };
 return db;
}
