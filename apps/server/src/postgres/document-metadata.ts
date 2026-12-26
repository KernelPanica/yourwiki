/** Native PostgreSQL repository foundation. Deliberately not selected by openDatabase yet. */
import {randomUUID} from 'node:crypto';
import type {BlobRef} from '../storage/blobs.ts';
import {stagePreparedVersion} from './preview-request.ts';
type CreateInput = {userId:string;groupId:string;parentId:string|null;title:string;format:string};
export interface PgConnection {
 query(sql:string, values?:unknown[]):Promise<{rows:Record<string,unknown>[];rowCount:number|null}>;
 release():void;
}
export interface PgPool {connect():Promise<PgConnection>}
type Rule={read?:boolean;write?:boolean;visible?:boolean};
type Policy=Record<string,Rule>;
type Resource={id:string;kind:string;parent_id:string|null;owner_id:string;group_id:string;policy:Policy;group_policies:Policy;user_policies:Policy;inherit_permissions:number;export_disabled:number;trashed:number;acl_revision:string};
export interface DocumentMetadata {id:string;title:string;format:string;local_revision:string;metadata_revision:string;created_at:string}
export class MetadataError extends Error {code:'INVALID_REQUEST'|'ACCESS_DENIED'|'NOT_FOUND'|'CONFLICT';constructor(code:MetadataError['code']){super(code);this.code=code;}}
const rule=(value:Rule|undefined,action:'read'|'write')=>(!Object.hasOwn(value??{},'visible')||value?.visible===true)&&(action==='write'?value?.write===true:value?.read===true||value?.write===true);
export class PostgresDocumentMetadata {
 private pool:PgPool;
 constructor(pool:PgPool){this.pool=pool;}
 private async transaction<T>(action:(db:PgConnection)=>Promise<T>):Promise<T>{
  const db=await this.pool.connect();
  try{
   await db.query('BEGIN');
   // Directory and resource triggers take this lock too, so access cannot change between check and write.
   await db.query('SELECT id FROM directory_state WHERE id=1 FOR UPDATE');
   const result=await action(db);await db.query('COMMIT');return result;
  }catch(error){try{await db.query('ROLLBACK');}catch{/* Preserve the original connection/query error. */}throw error;}finally{db.release();}
 }
 private async active(db:PgConnection,user:string){
  return (await db.query('SELECT active,admin_role FROM users WHERE id=$1',[user])).rows[0];
 }
 private async allows(db:PgConnection,user:string,id:string,action:'read'|'write'){
  const actor=await this.active(db,user);if(actor?.active!==1)return false;
  const rows=(await db.query(`WITH RECURSIVE chain AS (
   SELECT r.*,0 AS depth,ARRAY[r.id] AS visited FROM resources r WHERE id=$1
   UNION ALL SELECT r.*,c.depth+1,c.visited||r.id FROM resources r JOIN chain c ON r.id=c.parent_id WHERE c.depth<33 AND NOT r.id=ANY(c.visited)
  ) SELECT * FROM chain ORDER BY depth`,[id])).rows as unknown as Resource[];
  if(!rows.length||rows.length>33||rows.some(row=>row.trashed)||rows.at(-1)?.parent_id!==null)return false;
  if(actor.admin_role==='giga'||actor.admin_role==='simple')return true;
  const groups=new Set((await db.query('SELECT group_id FROM memberships WHERE user_id=$1',[user])).rows.map(row=>row.group_id));
  const source=rows.find(row=>!row.inherit_permissions||row.parent_id===null)!;
  for(const item of rows){
   if(Object.hasOwn(item.user_policies,user))return rule(item.user_policies[user],action);
   if(!item.inherit_permissions)break;
  }
  const defaults=source.inherit_permissions===1&&source.parent_id===null;
  const matching=Object.entries(defaults?{}:source.group_policies).filter(([id])=>groups.has(id));
  if(matching.length)return matching.some(([,value])=>rule(value,action));
  const state=(await db.query('SELECT default_policy FROM directory_state WHERE id=1')).rows[0];
  const policy=defaults?state.default_policy as Policy:source.policy;
  const scope=user===source.owner_id?'owner':groups.has(source.group_id)?'group':'everyone';
  if(scope==='everyone'&&(await db.query('SELECT 1 FROM yourspace_registrations WHERE user_id=$1',[user])).rowCount)return false;
  return rule(policy[scope],action);
 }
 private title(value:string){const title=value.trim();if(!title||title.length>200||/[\x00-\x1f]/.test(title))throw new MetadataError('INVALID_REQUEST');return title;}
 private async insertDocument(db:PgConnection,input:CreateInput):Promise<DocumentMetadata>{
  const title=this.title(input.title);if(!/^[a-z0-9][a-z0-9.-]{0,31}$/.test(input.format))throw new MetadataError('INVALID_REQUEST');
   const actor=await this.active(db,input.userId);
   if(actor?.active!==1)throw new MetadataError('ACCESS_DENIED');
   let groupId = input.groupId;
   if (input.parentId !== null) {
    const parent = (await db.query("SELECT kind,group_id FROM resources WHERE id=$1", [input.parentId])).rows[0];
    if (parent?.kind !== 'folder' || !await this.allows(db,input.userId,input.parentId,'read')) throw new MetadataError('NOT_FOUND');
    if (!await this.allows(db,input.userId,input.parentId,'write')) throw new MetadataError('ACCESS_DENIED');
    groupId = String(parent.group_id);
   } else {
    const group = await db.query('SELECT 1 FROM groups WHERE id=$1 AND trashed_at IS NULL AND purged_at IS NULL', [groupId]);
    if (!group.rowCount || (actor.admin_role === 'member' &&
      !(await db.query('SELECT 1 FROM memberships WHERE user_id=$1 AND group_id=$2', [input.userId,groupId])).rowCount)) throw new MetadataError('ACCESS_DENIED');
   }
   const id=randomUUID();
   await db.query("INSERT INTO resources(id,kind,parent_id,owner_id,group_id) VALUES($1,'document',$2,$3,$4)",[id,input.parentId,input.userId,groupId]);
   const row=await db.query('INSERT INTO documents(id,title,format,created_at) VALUES($1,$2,$3,$4) RETURNING id,title,format,local_revision,metadata_revision,created_at',[id,title,input.format,Date.now()]);
   return row.rows[0] as unknown as DocumentMetadata;
 }

 async create(input:CreateInput):Promise<DocumentMetadata>{
  return (await this.transaction(async db=>(await this.insertDocument(db,input))));
 }

 /** Commit a previously stored local blob together with its owner, revision and preview job. */
 async createWithSource(input:CreateInput,blob:BlobRef){
  return (await this.transaction(async db=>{
   const document=await this.insertDocument(db,input);
   const version=await stagePreparedVersion(db,document.id,0,input.userId,blob,'preview-v2',Date.now());
   await db.query("INSERT INTO events(kind,document_id,payload,created_at) VALUES('document.accepted',$1,'{}',$2)",[document.id,Date.now()]);
   return {documentId:document.id,...version};
  }));
 }

 /** For native local documents. Provider delivery and Office editing require separate coordination. */
 async saveLocalSource(user:string,id:string,baseRevision:number,blob:BlobRef){
  return (await this.transaction(async db=>{
   const row=(await db.query(`SELECT r.owner_id,d.published_revision,d.provider_revision,u.admin_role
     FROM documents d JOIN resources r ON r.id=d.id JOIN users u ON u.id=$2 WHERE d.id=$1`,[id,user])).rows[0];
   if(!row || !await this.allows(db,user,id,'read') ||
       (row.published_revision===null && row.owner_id!==user && row.admin_role==='member'))throw new MetadataError('NOT_FOUND');
   if(!await this.allows(db,user,id,'write'))throw new MetadataError('ACCESS_DENIED');
   if(row.provider_revision!==null)throw new MetadataError('CONFLICT');
   return (await stagePreparedVersion(db,id,baseRevision,user,blob,'preview-v2',Date.now()));
  }));
 }
 async get(user:string,id:string):Promise<DocumentMetadata|null>{
  return (await this.transaction(async db=>{
   if(!await this.allows(db,user,id,'read'))return null;
   return (await db.query('SELECT id,title,format,local_revision,metadata_revision,created_at FROM documents WHERE id=$1',[id])).rows[0] as unknown as DocumentMetadata??null;
  }));
 }
 async publishedSource(user:string,id:string,requireLatest=false){
  return (await this.transaction(async db=>{
   if(!await this.allows(db,user,id,'read'))return null;
   const source=(await db.query(`SELECT d.format,v.digest,v.size FROM documents d
     JOIN previews p ON p.document_id=d.id AND p.revision=d.published_revision
     JOIN document_versions v ON v.document_id=p.document_id AND v.revision=p.revision
     WHERE d.id=$1 AND (NOT $2::boolean OR d.local_revision=d.published_revision)`,[id,requireLatest])).rows[0];
   if(!source)return null;
   const actor=await this.active(db,user);
   if(actor?.admin_role!=='giga'){
    const blocked=(await db.query(`WITH RECURSIVE ancestors AS (
      SELECT id,parent_id,export_disabled FROM resources WHERE id=$1
      UNION ALL SELECT r.id,r.parent_id,r.export_disabled FROM resources r JOIN ancestors a ON r.id=a.parent_id
     ) SELECT EXISTS(SELECT 1 FROM ancestors WHERE export_disabled=1)
        OR EXISTS(SELECT 1 FROM directory_state WHERE id=1 AND export_disabled=1) AS blocked`,[id])).rows[0];
    if(blocked.blocked)return 'denied' as const;
   }
   return {digest:String(source.digest),size:Number(source.size),format:String(source.format)};
  }));
 }
 async rename(user:string,id:string,title:string,expectedRevision:string):Promise<DocumentMetadata>{
  const normalized=this.title(title);if(!/^[1-9][0-9]*$/.test(expectedRevision))throw new MetadataError('INVALID_REQUEST');
  return (await this.transaction(async db=>{
   if(!await this.allows(db,user,id,'write'))throw new MetadataError('ACCESS_DENIED');
   const result=await db.query('UPDATE documents SET title=$1,metadata_revision=metadata_revision+1 WHERE id=$2 AND metadata_revision=$3 RETURNING id,title,format,local_revision,metadata_revision,created_at',[normalized,id,expectedRevision]);
   if(!result.rowCount)throw new MetadataError('CONFLICT');
   return result.rows[0] as unknown as DocumentMetadata;
  }));
 }
 async setPersonalRule(actor:string,id:string,user:string,value:Rule,expectedRevision:string):Promise<string>{
  if(!/^[1-9][0-9]*$/.test(expectedRevision)||Object.keys(value).some(key=>!['read','write','visible'].includes(key))||Object.values(value).some(value=>typeof value!=='boolean'))throw new MetadataError('INVALID_REQUEST');
  return (await this.transaction(async db=>{
   const owner=(await db.query('SELECT owner_id FROM resources WHERE id=$1',[id])).rows[0];
   const account=await this.active(db,actor);
   if(account?.active!==1||owner?.owner_id!==actor&&!['giga','simple'].includes(String(account.admin_role)))throw new MetadataError('ACCESS_DENIED');
   const result=await db.query('UPDATE resources SET user_policies=jsonb_set(user_policies,ARRAY[$1::text],$2::jsonb) WHERE id=$3 AND acl_revision=$4 RETURNING acl_revision',[user,JSON.stringify(value),id,expectedRevision]);
   if(!result.rowCount)throw new MetadataError('CONFLICT');return String(result.rows[0].acl_revision);
  }));
 }
}
