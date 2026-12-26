import {createAsyncApiKeyService,ApiKeyError,apiKeyDeadline,apiKeyExpiryIso,type ApiKeyRecord} from '@yourworkspace/api-keys';
import {transaction,type Database} from '../database.ts';
export const wikiApiOperation='wiki:documents:metadata';
export const wikiApiOperations=[wikiApiOperation,'wiki:documents:resolve'] as const;
export const wikiApiGroups=[{title:'Документы Wiki',choices:[{id:wikiApiOperation,label:'Метаданные документов',hint:'Чтение названия, состояния и доступности документа'},{id:'wiki:documents:resolve',label:'Поиск документа по ссылке',hint:'Разрешение сохранённых ссылок Wiki и источников'}]}];
type Row={id:string;label:string;token_hash:string;owner_id:string;auth_version:number;audience:string;operations:string;created_at:number;expires_at:number;revoked_at:number|null};
export class WikiApiKeys {
 private db:Database;private clock:()=>number;
 constructor(db:Database,clock:()=>number=Date.now){this.db=db;this.clock=clock;}
 private async eligible(id:string):Promise<boolean>{return !!(await this.db.prepare("SELECT 1 FROM users WHERE id=? AND active=1 AND trashed_at IS NULL AND purged_at IS NULL AND admin_role='giga'").get(id));}
 private service(label=''){
  return createAsyncApiKeyService({prefix:'ywiki_',catalog:{yourwiki:{operations:wikiApiOperations,allowNoExpiry:true}},now:this.clock,
   authorizeIssue:async actor=>(await this.eligible(actor)),authorizeRevoke:async actor=>(await this.eligible(actor)),ownerEligible:async owner=>(await this.eligible(owner)),
   persist:async record=>{const user=(await this.db.prepare('SELECT auth_version FROM users WHERE id=?').get(record.ownerId)) as {auth_version:number};(await this.db.prepare('INSERT INTO product_api_keys(id,label,token_hash,owner_id,auth_version,audience,operations,created_at,expires_at,revoked_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(record.id,label,record.tokenHash,record.ownerId,user.auth_version,record.audience,JSON.stringify(record.operations),record.createdAt,record.expiresAt,record.revokedAt));},
   findByHash:async hash=>{const row=(await this.db.prepare('SELECT k.* FROM product_api_keys k JOIN users u ON u.id=k.owner_id AND u.auth_version=k.auth_version WHERE k.token_hash=?').get(hash)) as Row|undefined;if(!row)return;let operations:unknown;try{operations=JSON.parse(row.operations);}catch{return;}if(!Array.isArray(operations)||operations.some(v=>typeof v!=='string'))return;return {id:row.id,ownerId:row.owner_id,tokenHash:row.token_hash,audience:row.audience,operations,createdAt:row.created_at,expiresAt:row.expires_at,revokedAt:row.revoked_at} as ApiKeyRecord;},
   markRevoked:async (id,now)=>(await this.db.prepare('UPDATE product_api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(now,id)).changes===1,
  });
 }
 private validate(label:string,ttlSeconds:number,operations:readonly string[]){
  if(!label||label!==label.trim()||label.length>100||/[\u0000-\u001f\u007f]/.test(label)||!Number.isSafeInteger(ttlSeconds)||ttlSeconds<0||!operations.length||new Set(operations).size!==operations.length||operations.some(op=>!wikiApiOperations.includes(op as typeof wikiApiOperations[number])))throw new TypeError('Invalid API key input');
 }
 async list(actor?:string){return ((await this.db.prepare('SELECT k.*,u.auth_version AS current_auth_version FROM product_api_keys k JOIN users u ON u.id=k.owner_id ORDER BY k.created_at DESC,k.id').all()) as (Row & {current_auth_version:number})[]).map(row=>{let operations:string[]=[];try{const parsed=JSON.parse(row.operations);if(Array.isArray(parsed)&&parsed.every(op=>typeof op==='string'))operations=parsed;}catch{}return {id:row.id,label:row.label,expiresAt:apiKeyExpiryIso(row.expires_at),revoked:row.revoked_at!==null,permissions:wikiApiGroups.flatMap(group=>group.choices).filter(choice=>operations.includes(choice.id)).map(choice=>choice.label).join(' · '),...(row.owner_id===actor&&row.auth_version===row.current_auth_version&&row.revoked_at===null&&row.expires_at>this.clock()?{selected:operations}:{})};});}
 async issue(actor:string,label:string,ttlSeconds:number,operations:readonly string[]=[wikiApiOperation]){
  this.validate(label,ttlSeconds,operations);
  return (await transaction(this.db,async ()=>(await this.service(label).issue(actor,{audience:'yourwiki',operations,ttlSeconds}))));
 }
 async update(actor:string,id:string,label:string,ttlSeconds:number,operations:readonly string[]){
  this.validate(label,ttlSeconds,operations);
  return transaction(this.db,async()=>{
   if(!(await this.eligible(actor)))throw new ApiKeyError('forbidden');
   const now=this.clock(),expiresAt=apiKeyDeadline(ttlSeconds,now);
   const result=await this.db.prepare(`UPDATE product_api_keys SET label=?,operations=?,expires_at=? WHERE id=? AND owner_id=? AND revoked_at IS NULL AND expires_at>? AND auth_version=(SELECT auth_version FROM users WHERE id=?)`).run(label,JSON.stringify(operations),expiresAt,id,actor,now,actor);
   if(result.changes!==1)throw new ApiKeyError('not_found');
  });
 }
 async revoke(actor:string,id:string){return (await transaction(this.db,async ()=>(await this.service().revoke(actor,id))));}
 async verify(token:unknown,operation:string=wikiApiOperation){return (await this.service().verify(token,{audience:'yourwiki',operation}));}
}
