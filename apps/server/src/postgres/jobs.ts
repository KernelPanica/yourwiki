import {randomUUID} from 'node:crypto';
import {encodeJob,jobKinds,failureCode,type JobInput} from '../job-contract.ts';
import {time,leaseExpiresAt,retryAvailableAt} from '@yourworkspace/service/queue-timing';
import type {ClaimedJob} from '../jobs.ts';

interface Queryable {query(sql:string,params:unknown[]):Promise<{rows:Record<string,unknown>[];rowCount:number|null}>}
const owned="id=$1 AND lease_token=$2 AND state='running' AND lease_until>$3";
export class PostgresJobQueue {
  private db:Queryable;
  /** A pool, or the transaction client when the job and its document must commit together. */
  constructor(db:Queryable){this.db=db}
  async enqueue(input:JobInput,now=Date.now()){
    time(now);
    const {encoded,max}=encodeJob(input);
    const {rows}=await this.db.query(`INSERT INTO jobs(id,kind,dedupe_key,payload,available_at,max_attempts,created_at)
      VALUES($1,$2,$3,$4::jsonb,$5,$6,$5)
      ON CONFLICT(kind,dedupe_key) DO UPDATE SET dedupe_key=excluded.dedupe_key WHERE jobs.payload=excluded.payload
      RETURNING id`,[randomUUID(),input.kind,input.key,encoded,now,max]);
    if(!rows.length)throw Error('Different payload under the same job key');
    return String(rows[0].id);
  }
  async claim(now=Date.now(),leaseMs=30000,kind?:string|readonly string[]):Promise<ClaimedJob|null>{
    const expires=leaseExpiresAt(now,leaseMs);
    const kinds=jobKinds(kind),token=randomUUID();
    const {rows}=await this.db.query(`WITH exhausted AS (
      UPDATE jobs SET state='failed',lease_token=NULL,lease_until=NULL,error_code='RETRY_EXHAUSTED'
      WHERE state IN ('queued','running') AND attempts>=max_attempts AND (state='queued' OR lease_until<=$1)
        AND ($2::text[] IS NULL OR kind=ANY($2))
    ), candidate AS (
      SELECT id,state FROM jobs WHERE state IN ('queued','running') AND attempts<max_attempts AND
        ((state='queued' AND available_at<=$1) OR (state='running' AND lease_until<=$1)) AND ($2::text[] IS NULL OR kind=ANY($2))
      ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1
    )
    UPDATE jobs j SET state='running',lease_token=$3,lease_until=$4,attempts=j.attempts+1
    FROM candidate c WHERE j.id=c.id RETURNING j.id,j.kind,j.payload,j.attempts,c.state='running' AS reclaimed`,[now,kind===undefined?null:kinds,token,expires]);
    if(!rows.length)return null;
    const r=rows[0];return {id:String(r.id),kind:String(r.kind),payload:r.payload as Record<string,unknown>,attempts:Number(r.attempts),token,reclaimed:r.reclaimed===true};
  }
  async owns(claim:Pick<ClaimedJob,'id'|'token'>,now=Date.now()){
    time(now);return (await this.db.query('SELECT 1 FROM jobs WHERE '+owned,[claim.id,claim.token,now])).rowCount===1;
  }
  async renew(claim:ClaimedJob,now=Date.now(),leaseMs=30000){
    const expires=leaseExpiresAt(now,leaseMs);return (await this.db.query('UPDATE jobs SET lease_until=$4 WHERE '+owned,[claim.id,claim.token,now,expires])).rowCount===1;
  }
  async complete(claim:ClaimedJob,now=Date.now()){
    time(now);return (await this.db.query("UPDATE jobs SET state='succeeded',lease_token=NULL,lease_until=NULL,error_code=NULL WHERE "+owned,[claim.id,claim.token,now])).rowCount===1;
  }
  async fail(claim:ClaimedJob,code:string,now=Date.now(),retryDelay=60000){
    failureCode(code);const available=retryAvailableAt(now,retryDelay);
    return (await this.db.query("UPDATE jobs SET state=CASE WHEN attempts<max_attempts THEN 'queued' ELSE 'failed' END,lease_token=NULL,lease_until=NULL,error_code=$4,available_at=$5 WHERE "+owned,[claim.id,claim.token,now,code,available])).rowCount===1;
  }
  async reject(claim:ClaimedJob,code:string,now=Date.now()){
    time(now);failureCode(code);return (await this.db.query("UPDATE jobs SET state='failed',lease_token=NULL,lease_until=NULL,error_code=$4 WHERE "+owned,[claim.id,claim.token,now,code])).rowCount===1;
  }
  async status(id:string){
    const row=(await this.db.query('SELECT * FROM jobs WHERE id=$1',[id])).rows[0];
    return row?{...row,available_at:Number(row.available_at),created_at:Number(row.created_at),lease_until:row.lease_until===null?null:Number(row.lease_until)}:null;
  }
}
