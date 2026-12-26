import {transaction,type Database} from '../database.ts';
import {DocumentError} from '../document-errors.ts';
import type {SourceDeliveryStatus} from './delivery-status.ts';
import type {ProviderSyncStatus} from './sync-status.ts';
import type {SyncActionTicket} from './sync-actions.ts';

export type ProviderOperationKind='delivery'|'sync'|'action';
export type ProviderOperationStatus=SourceDeliveryStatus|ProviderSyncStatus|SyncActionTicket|null;
export interface ProviderOperationTimelineEvent {cursor:string;documentId:string;kind:ProviderOperationKind;serverTime:number;status:ProviderOperationStatus}
type Row={cursor:string;document_id:string;kind:ProviderOperationKind;server_time:number;status:string};
/** ACL/session-bound cursor validation belongs to the HTTP caller. No secrets or provider IO. */
export class ProviderOperationTimeline {
 private db:Database;private postgres:boolean;
 constructor(db:Database){this.db=db;this.postgres='dialect' in db&&db.dialect==='postgres';}
 private async capture(documentId:string){
  if(this.postgres)(await this.db.prepare('SELECT provider_operation_capture(ARRAY[?]::text[])').get(documentId));
  else (await this.db.prepare('INSERT INTO provider_operation_capture_requests(document_id) VALUES(?)').run(documentId));
 }
 private async serverTime(){
  const sql=this.postgres?'SELECT CAST(EXTRACT(EPOCH FROM clock_timestamp())*1000 AS BIGINT) AS now':"SELECT CAST((julianday('now')-2440587.5)*86400000 AS INTEGER) AS now";
  return Number(((await this.db.prepare(sql).get()) as {now:number}).now);
 }
 private async cursor(documentId:string){return ((await this.db.prepare('SELECT CAST(COALESCE(MAX(id),0) AS TEXT) AS cursor FROM provider_operation_events WHERE document_id=?').get(documentId)) as {cursor:string}).cursor;}
 async snapshot(documentId:string,_now=Date.now()){
  return (await transaction(this.db,async ()=>{
   (await this.capture(documentId));
   const rows=(await this.db.prepare('SELECT kind,status FROM provider_operation_heads WHERE document_id=?').all(documentId)) as {kind:ProviderOperationKind;status:string}[];
   if(rows.length!==3)throw new DocumentError('NOT_FOUND');
   const statuses=Object.fromEntries(rows.map(row=>[row.kind,JSON.parse(row.status)])) as {delivery:SourceDeliveryStatus;sync:ProviderSyncStatus;action:SyncActionTicket|null};
   return {cursor:(await this.cursor(documentId)),serverTime:(await this.serverTime()),statuses};
  }));
 }
 async page(documentId:string,after:string,limit=100,since=0,_now=Date.now()){
  if(!/^(0|[1-9][0-9]{0,18})$/.test(after)||BigInt(after)>9223372036854775807n||!Number.isInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(since)||since<0)throw new DocumentError('INVALID_REQUEST');
  return (await transaction(this.db,async ()=>{
   (await this.capture(documentId));
   if(!(await this.db.prepare('SELECT 1 FROM documents WHERE id=?').get(documentId)))throw new DocumentError('NOT_FOUND');
   const rows=(await this.db.prepare('SELECT CAST(id AS TEXT) AS cursor,document_id,kind,server_time,status FROM provider_operation_events WHERE document_id=? AND id>CAST(? AS BIGINT) AND server_time>=? ORDER BY id LIMIT ?').all(documentId,after,since,limit+1)) as Row[];
   const hasMore=rows.length>limit;
   const items:ProviderOperationTimelineEvent[]=rows.slice(0,limit).map(row=>({cursor:row.cursor,documentId:row.document_id,kind:row.kind,serverTime:Number(row.server_time),status:JSON.parse(row.status)}));
   return {items,nextCursor:hasMore?items.at(-1)!.cursor:(await this.cursor(documentId)),hasMore,serverTime:(await this.serverTime())};
  }));
 }
}
