import {AccessService} from '../access.ts';
import {documentSourceAdmissionSql} from '../document-visibility.ts';
import {readTransaction,type Database} from '../database.ts';
import {GoogleOriginals} from '../providers/google-grant-sync.ts';

export type LinkedDocument={
 id:string|null;url:string|null;title:string|null;
 state:'available'|'trashed'|'deleted'|'unavailable';access:'read'|'write'|'none';
 source:{type:string;name:string}|null;
 original:{available:boolean;url?:string;reason?:string};canRequestAccess:false;
};
const hidden=():LinkedDocument=>({id:null,url:null,title:null,state:'unavailable',access:'none',source:null,original:{available:false,reason:'not_available'},canRequestAccess:false});
const validId=(id:string)=>/^[A-Za-z0-9_-]{1,128}$/.test(id);

/** Live metadata by stable identity. This service never reads file contents or calls a provider. */
export class LinkedDocuments{
 private access:AccessService;
 private originals:GoogleOriginals;
 private origin:string;
 private db:Database;
 constructor(db:Database,publicUrl:string){
  this.db=db;
  this.origin=new URL(publicUrl).origin;
  this.access=new AccessService(db);
  this.originals=new GoogleOriginals(db);
 }
 /** Return the same readable sources as the library. Filtering and role validation
  * happen in a single snapshot, without sharing folders, filenames or counts of denied rows. */
 async search(userId:string|null,query:string,after=''){
  const items:{id:string;title:string;url:string}[]=[];
  if(!userId||!query.trim())return {items,nextCursor:null};
  return readTransaction(this.db,async()=>{
   let cursor=after;
   for(;;){
    const rows=await this.db.prepare(`SELECT d.id,d.title FROM documents d JOIN resources r ON r.id=d.id JOIN users u ON u.id=?
      WHERE u.admin_role='member' AND u.active=1 AND u.trashed_at IS NULL AND u.purged_at IS NULL
      AND d.local_revision>0 AND r.trashed=0 AND (d.published_revision IS NOT NULL OR (${documentSourceAdmissionSql}))
      AND NOT EXISTS(SELECT 1 FROM resource_tombstones t WHERE t.resource_id=d.id)
      AND NOT EXISTS(SELECT 1 FROM dashboard_local_file x WHERE d.id=x.document_id OR d.id=x.previous_document_id)
      AND d.id>? AND yourwiki_title_matches(d.title,?) ORDER BY d.id LIMIT 64`).all(userId,cursor,query.trim()) as {id:string;title:string}[];
    for(const row of rows){
      cursor=row.id;
      if(!validId(row.id)||!(await this.access.allows(userId,row.id,'read')))continue;
      if(items.length===20)return {items,nextCursor:items.at(-1)!.id};
      items.push({...row,url:this.origin+'/documents/'+encodeURIComponent(row.id)});
    }
    if(rows.length<64)return {items,nextCursor:null};
   }
  });
 }

 async metadata(userId:string|null,id:string|null,memberOnly=false):Promise<LinkedDocument>{
  if(!userId||!id||!validId(id))return hidden();
  return (await readTransaction(this.db,async ()=>{
   // Keep the privilege check in the same snapshot as ACL evaluation. A concurrent
   // promotion cannot give an opaque token administrator rights without MFA.
   if(memberOnly&&!(await this.db.prepare("SELECT 1 FROM users WHERE id=? AND admin_role='member'").get(userId)))return hidden();
   if(!(await this.access.allowsMetadata(userId,id)))return hidden();
   const document=(await this.db.prepare(`SELECT d.title,r.trashed,EXISTS(SELECT 1 FROM resource_tombstones t WHERE t.resource_id=d.id) AS deleted
    FROM documents d JOIN resources r ON r.id=d.id WHERE d.id=? AND NOT EXISTS(SELECT 1 FROM dashboard_local_file x WHERE d.id=x.document_id OR d.id=x.previous_document_id)`).get(id)) as {title:string;trashed:number;deleted:number}|undefined;
   if(!document)return hidden();
   // Trashing a containing folder also hides its documents from ordinary reads.
   const ancestor=(await this.db.prepare(`WITH RECURSIVE chain(id,parent_id,trashed) AS (
    SELECT id,parent_id,trashed FROM resources WHERE id=?
    UNION ALL SELECT r.id,r.parent_id,r.trashed FROM resources r JOIN chain c ON r.id=c.parent_id)
    SELECT MAX(trashed) AS trashed FROM chain`).get(id)) as {trashed:number};
   const state=document.deleted?'deleted':ancestor.trashed?'trashed':'available';
   const source=(await this.db.prepare(`SELECT c.provider,c.label FROM provider_source_bindings b JOIN provider_connections c ON c.id=b.connection_id WHERE b.document_id=?`).get(id)) as {provider:string;label:string}|undefined;
   let original:LinkedDocument['original']={available:false,reason:'source_access_not_verified'};
   if(state==='available'&&source?.provider==='google'){
    const described=(await this.originals.describe(userId,id));
    original=described.available?{available:true,url:described.url}:{available:false,reason:described.reason};
   }
   return {id,url:this.origin+'/documents/'+encodeURIComponent(id),title:state==='deleted'?null:document.title,state,
    access:state==='available'?((await this.access.allows(userId,id,'write'))?'write':'read'):'none',
    source:state==='deleted'?null:source?{type:source.provider,name:source.label}:{type:'local',name:'YourWiki'},original,canRequestAccess:false};
  }));
 }
 async resolve(userId:string|null,value:string,memberOnly=false):Promise<LinkedDocument>{
  let url:URL;
  try{url=new URL(value);}catch{return hidden();}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return hidden();
  if(url.origin===this.origin){
   const match=/^\/documents\/([^/]+)\/?$/.exec(url.pathname);
   if(!match)return hidden();
   let id:string;
   try{id=decodeURIComponent(match[1]);}catch{return hidden();}
   return (await this.metadata(userId,id,memberOnly));
  }
  let reference:string|undefined;
  if(url.protocol==='https:'&&['docs.google.com','drive.google.com'].includes(url.hostname)&&!url.port){
   reference=/^\/(?:document|spreadsheets|presentation|file)\/d\/([A-Za-z0-9_-]+)(?:\/|$)/.exec(url.pathname)?.[1];
   if(!reference&&url.hostname==='drive.google.com'&&['/open','/file','/uc'].includes(url.pathname))reference=url.searchParams.get('id')??undefined;
   if(reference&&!/^[A-Za-z0-9_-]{1,255}$/.test(reference))return hidden();
  }
  // Match stored source identities only. An arbitrary URL is never fetched.
  const rows=(reference?(await this.db.prepare(`SELECT b.document_id FROM provider_source_bindings b JOIN provider_connections c ON c.id=b.connection_id WHERE c.provider='google' AND b.reference=? ORDER BY b.document_id LIMIT 1000`).all(reference)):
   (await this.db.prepare(`SELECT document_id FROM provider_source_bindings WHERE reference=? ORDER BY document_id LIMIT 1000`).all(url.href))) as {document_id:string}[];
  for(const row of rows){const metadata=(await this.metadata(userId,row.document_id,memberOnly));if(metadata.state!=='unavailable')return metadata;}
  return hidden();
 }
}
