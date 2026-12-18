// Canonical SDK source. Product copies are synchronized by sync-postgres-transport.mjs.
import { Worker } from "node:worker_threads";

const source = String.raw`
const {parentPort,workerData}=require('node:worker_threads');
const {randomUUID}=require('node:crypto');
let client, connection;
const moduleReady=import(workerData.module).then(({default:pg})=>{for(const oid of workerData.numericOids)pg.types.setTypeParser(oid,Number);return pg;});
moduleReady.catch(()=>{});
async function discard(db) {if(client===db){client=undefined;connection=undefined;}try{await db.end();}catch{}}
async function connected(pin,timeoutMs) {
 if(pin && (!client || connection!==pin)) throw Object.assign(Error('PostgreSQL transaction connection was lost'),{code:'08007'});
 if(client) return client;
 const pg=await moduleReady;
 const candidate=new pg.Client({connectionString:workerData.url,connectionTimeoutMillis:timeoutMs,statement_timeout:120000,options:workerData.connectionOptions});
 candidate.on('error',()=>{if(client===candidate){client=undefined;connection=undefined;}});
 try{await candidate.connect();}catch(error){void discard(candidate);throw error;}
 client=candidate;connection=randomUUID();return client;
}
async function handle({text,values,shared,pin,timeoutMs}) {
 const state=new Int32Array(shared,0,2);let response,db;
 try {
  db=await connected(pin,timeoutMs);
  const result=await db.query({text,values,rowMode:'array',query_timeout:timeoutMs});
  const last=Array.isArray(result)?result[result.length-1]:result;
  response={rows:last?.rows??[],fields:last?.fields?.map(f=>f.name)??[],changes:last?.rowCount??0,connection};
 }catch(error){
  const code=error.code??'';
  const lost=/^(08|57P0)/.test(code) || (code!=='55P03' && /timeout|terminated|closed|ECONN|EPIPE|socket hang up/i.test(error.message));
  if(db && lost) {
   void discard(db);
   response={error:'PostgreSQL connection lost after dispatch; outcome is unknown',code:'08007'};
  } else response={error:error.message,code:error.code??'POSTGRES_ERROR'};

 }
 let bytes=Buffer.from(JSON.stringify(response));
 if(bytes.length>shared.byteLength-8) bytes=Buffer.from(JSON.stringify({error:'PostgreSQL response exceeds limit',code:'RESPONSE_TOO_LARGE'}));
 new Uint8Array(shared,8,bytes.length).set(bytes);Atomics.store(state,1,bytes.length);Atomics.store(state,0,1);Atomics.notify(state,0);
}
let pending=Promise.resolve();
parentPort.on('message',message=>{pending=pending.then(()=>handle(message));});
`;

export interface PostgresResult {
  rows: unknown[][];
  fields: string[];
  changes: number;
  connection: string;
}

export function postgresQueryTimeout(value = process.env.YWS_POSTGRES_QUERY_TIMEOUT_MS): number {
  if (value === undefined || value === "") return 30_000;
  const ms = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(ms) || ms < 1 || ms > 120_000)
    throw new Error("YWS_POSTGRES_QUERY_TIMEOUT_MS must be 1..120000");
  return ms;
}

export class PostgresTransport {
  private worker: Worker | undefined;
  private shared = new SharedArrayBuffer(8 + 4 * 1024 * 1024);
  private readonly defaultTimeout = postgresQueryTimeout();
  private closed = false;
  private readonly config: {url:string;module:string;numericOids:number[];connectionOptions?:string};
  constructor(config: {url:string;module:string;numericOids:number[];connectionOptions?:string}) {
    this.config = config;
  }
  query(text:string,values:unknown[],timeout:number|undefined,pin:string|undefined,pinned:boolean):PostgresResult {
    if (this.closed) throw new Error("PostgreSQL database is closed");
    if (pinned && (!this.worker || !pin))
      throw Object.assign(new Error("PostgreSQL transaction connection was lost"), {code:"08007"});
    const timeoutMs = timeout ?? this.defaultTimeout;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000)
      throw new Error("Invalid PostgreSQL query timeout");
    if (!this.worker) {
      this.worker = new Worker(source,{eval:true,execArgv:[],workerData:this.config});
      this.worker.on("error",()=>{});
      this.worker.unref();
    }
    const shared = this.shared, state = new Int32Array(shared,0,2);
    Atomics.store(state,0,0);
    Atomics.store(state,1,0);
    this.worker.postMessage({text,values,shared,pin,timeoutMs});
    if (Atomics.wait(state,0,0,timeoutMs + 3000) === "timed-out") {
      void this.worker.terminate();
      this.worker = undefined;
      this.shared = new SharedArrayBuffer(8 + 4 * 1024 * 1024);
      throw Object.assign(new Error("PostgreSQL request timed out; its outcome is unknown"),{code:"08007"});
    }
    const result = JSON.parse(Buffer.from(shared,8,Atomics.load(state,1)).toString());
    if (result.error) throw Object.assign(new Error(result.error),{code:result.code});
    return result;
  }
  close() {
    this.closed = true;
    const worker=this.worker;
    this.worker=undefined;
    return worker?.terminate() ?? Promise.resolve(0);
  }
}
