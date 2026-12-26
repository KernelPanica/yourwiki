import {randomUUID,createHash} from 'node:crypto';
import {transaction,type Database} from '../database.ts';
import {SecretConfigs} from './secret-config.ts';
import {OAuthConfigs,type OAuthCredentials} from './oauth-config.ts';
import {ProviderError} from './adapter.ts';
export type OAuthRefreshLease={readonly requestId:string;credentials:()=>Promise<OAuthCredentials>;check:()=>Promise<void>;dispatch:()=>Promise<void>;accept:(refreshToken?:string)=>Promise<void>;release:()=>Promise<void>;unknown:()=>Promise<void>};
type Row={connection_id:string;connection_revision:number;request_id:string;owner_token:string;refresh_hash:string;state:'reserved'|'dispatched'|'complete'|'unknown';lease_until:number};
function invalid():never{throw new ProviderError('PROVIDER_CONFIG_CHANGED');}
/** One durable refresh attempt per connection. No network calls or plaintext persistence. */
export class OAuthRefreshes{
 private db:Database;private configs:OAuthConfigs;private clock:()=>number;
 constructor(db:Database,configs:SecretConfigs,options:{clock?:()=>number}={}){this.db=db;this.configs=new OAuthConfigs(db,configs);this.clock=options.clock??Date.now;}
 private now(){const value=this.clock();if(!Number.isSafeInteger(value)||value<0||value>Number.MAX_SAFE_INTEGER-60000)invalid();return value;}
 private boundary<T>(action:()=>T):T{try{if(this.db.inTransaction)invalid();return action();}catch{return invalid();}}
 async claim(connectionId:string,revision:number):Promise<OAuthRefreshLease|null>{return (await this.boundary(async ()=>{
  const auth=(await this.configs.lease(connectionId,revision)),requestId=randomUUID(),owner=randomUUID(),refreshHash=createHash('sha256').update((await auth.credentials()).refreshToken).digest('hex');
  const row=async ()=>(await this.db.prepare('SELECT * FROM provider_oauth_refreshes WHERE connection_id=?').get(connectionId)) as Row|undefined;
  const result=(await transaction(this.db,async ()=>{
   (await auth.check());const now=this.now(),old=(await row());
   if(old&&(old.state==='reserved'?old.connection_revision===revision:old.refresh_hash===refreshHash)){
    if(old.state==='unknown')return 'unknown';
    if(old.state==='dispatched'&&old.lease_until<=now){(await this.db.prepare("UPDATE provider_oauth_refreshes SET state='unknown',updated_at=? WHERE connection_id=?").run(now,connectionId));return 'unknown';}
    if(old.state!=='complete'&&old.lease_until>now)return 'busy';
   }
   (await this.db.prepare("INSERT INTO provider_oauth_refreshes VALUES(?,?,?,?,?,'reserved',?,?,?) ON CONFLICT(connection_id) DO UPDATE SET connection_revision=excluded.connection_revision,refresh_hash=excluded.refresh_hash,request_id=excluded.request_id,owner_token=excluded.owner_token,state=excluded.state,lease_until=excluded.lease_until,created_at=excluded.created_at,updated_at=excluded.updated_at").run(connectionId,revision,refreshHash,requestId,owner,now+60000,now,now));return 'claimed';
  }));
  if(result==='unknown')invalid();if(result==='busy')return null;
  const owned=async (state:Row['state'],expired=false)=>{const current=(await row());if(!current||current.request_id!==requestId||current.owner_token!==owner||current.connection_revision!==revision||current.state!==state||!expired&&current.lease_until<=this.now())invalid();};
  const transition=async (state:Row['state'])=>(await this.db.prepare('UPDATE provider_oauth_refreshes SET state=?,updated_at=? WHERE connection_id=? AND request_id=? AND owner_token=?').run(state,this.now(),connectionId,requestId,owner));
  return Object.freeze({requestId,credentials:async ()=>(await auth.credentials()),check:async ()=>(await auth.check()),
   dispatch:async ()=>(await this.boundary(async ()=>(await transaction(this.db,async ()=>{(await auth.check());(await owned('reserved'));(await transition('dispatched'));})))),
   accept:async (next?:string)=>(await this.boundary(async ()=>{(await auth.rotate(next??(await auth.credentials()).refreshToken,async ()=>{(await owned('dispatched'));(await transition('complete'));}));})),
   release:async ()=>(await this.boundary(async ()=>(await transaction(this.db,async ()=>{(await owned('reserved',true));(await transition('complete'));})))),
   unknown:async ()=>(await this.boundary(async ()=>(await transaction(this.db,async ()=>{(await owned('dispatched',true));(await transition('unknown'));}))))
  });
 }));}
}
