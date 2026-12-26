import {createAsyncApiKeyService,type ApiKeyRecord} from '@yourworkspace/api-keys';
import {transaction,type Database} from '../database.ts';
export const wikiApiOperation='wiki:documents:metadata';
type Row={id:string;label:string;token_hash:string;owner_id:string;auth_version:number;audience:string;operations:string;created_at:number;expires_at:number;revoked_at:number|null};
export class WikiApiKeys {
 private db:Database;private clock:()=>number;
 constructor(db:Database,clock:()=>number=Date.now){this.db=db;this.clock=clock;}
 private async eligible(id:string):Promise<boolean>{return !!(await this.db.prepare("SELECT 1 FROM users WHERE id=? AND active=1 AND admin_role='giga'").get(id));}
 private service(label=''){
  return createAsyncApiKeyService({prefix:'ywiki_',catalog:{yourwiki:{operations:[wikiApiOperation]}},now:this.clock,
   authorizeIssue:async actor=>(await this.eligible(actor)),authorizeRevoke:async actor=>(await this.eligible(actor)),ownerEligible:async owner=>(await this.eligible(owner)),
   persist:async record=>{const user=(await this.db.prepare('SELECT auth_version FROM users WHERE id=?').get(record.ownerId)) as {auth_version:number};(await this.db.prepare('INSERT INTO product_api_keys(id,label,token_hash,owner_id,auth_version,audience,operations,created_at,expires_at,revoked_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(record.id,label,record.tokenHash,record.ownerId,user.auth_version,record.audience,JSON.stringify(record.operations),record.createdAt,record.expiresAt,record.revokedAt));},
   findByHash:async hash=>{const row=(await this.db.prepare('SELECT k.* FROM product_api_keys k JOIN users u ON u.id=k.owner_id AND u.auth_version=k.auth_version WHERE k.token_hash=?').get(hash)) as Row|undefined;if(!row)return;let operations:unknown;try{operations=JSON.parse(row.operations);}catch{return;}if(!Array.isArray(operations)||operations.some(v=>typeof v!=='string'))return;return {id:row.id,ownerId:row.owner_id,tokenHash:row.token_hash,audience:row.audience,operations,createdAt:row.created_at,expiresAt:row.expires_at,revokedAt:row.revoked_at} as ApiKeyRecord;},
   markRevoked:async (id,now)=>(await this.db.prepare('UPDATE product_api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(now,id)).changes===1,
  });
 }
 async list(){return ((await this.db.prepare('SELECT id,label,expires_at,revoked_at FROM product_api_keys ORDER BY created_at DESC,id').all()) as Pick<Row,'id'|'label'|'expires_at'|'revoked_at'>[]).map(row=>({id:row.id,label:row.label,expiresAt:new Date(row.expires_at).toISOString(),revoked:row.revoked_at!==null}));}
 async issue(actor:string,label:string,ttlSeconds:number){
  if(!label||label!==label.trim()||label.length>100||/[\u0000-\u001f\u007f]/.test(label)||!Number.isSafeInteger(ttlSeconds))throw new TypeError('Invalid API key input');
  return (await transaction(this.db,async ()=>(await this.service(label).issue(actor,{audience:'yourwiki',operations:[wikiApiOperation],ttlSeconds}))));
 }
 async revoke(actor:string,id:string){return (await transaction(this.db,async ()=>(await this.service().revoke(actor,id))));}
 async verify(token:unknown){return (await this.service().verify(token,{audience:'yourwiki',operation:wikiApiOperation}));}
}
