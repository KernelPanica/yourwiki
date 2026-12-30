import {folderBreadcrumbs} from '../resource-breadcrumbs.ts';
import {AccessService} from '../access.ts';
import {documentSourceAdmissionSql} from '../document-visibility.ts';
import {readTransaction,type Database} from '../database.ts';
import {GoogleOriginals} from '../providers/google-grant-sync.ts';

type ResourceMatch={id:string;title:string;url:string;kind?:'folder'|'document';path?:string[]};
type Lookup={resources?:boolean;parent?:string|null;mfa?:boolean};
const folderName="COALESCE(f.name,g.title,'Folder')";
export type LinkedDocument={
 kind?:'document'|'folder';path?:string[];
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
 /** The optional tree projection is only returned to the internal Task client.
  * Ordinary document searches keep their original response shape. */
 async search(userId:string|null,query:string,after='',options:Lookup={}){
  const items:ResourceMatch[]=[];
  const term=query.trim(),parent=options.parent??null,folders=options.resources===true;
  if(!userId||(!term&&!folders))return {items,nextCursor:null};
  return readTransaction(this.db,async()=>{
   if(!await this.eligible(userId,options.mfa===true))return {items,nextCursor:null};
   if(parent&&!await this.access.allows(userId,parent,'read'))return {items,nextCursor:null};
   const title=`CASE WHEN r.kind='document' THEN d.title ELSE ${folderName} END`;
   const condition=term?`AND yourwiki_title_matches(${title},?)`:parent?'AND r.parent_id=?':'AND r.parent_id IS NULL';
   const candidates=this.db.prepare(`SELECT r.id,r.kind,r.parent_id,${title} AS title
    FROM resources r JOIN users u ON u.id=?
    LEFT JOIN documents d ON d.id=r.id LEFT JOIN folder_names f ON f.resource_id=r.id
    LEFT JOIN provider_google_folders g ON g.resource_id=r.id
    WHERE r.trashed=0 AND r.id>? AND (
      ${folders?"r.kind='folder' OR ":''}
      (r.kind='document' AND d.local_revision>0 AND (d.published_revision IS NOT NULL OR (${documentSourceAdmissionSql}))
       AND NOT EXISTS(SELECT 1 FROM dashboard_local_file x WHERE d.id=x.document_id OR d.id=x.previous_document_id)))
     AND NOT EXISTS(SELECT 1 FROM resource_tombstones t WHERE t.resource_id=r.id)
     ${condition} ORDER BY r.id LIMIT 64`);
   const paths=new Map<string,string[]>();
   let cursor=after;
   for(;;){
    const rows=await candidates.all(userId,cursor,...(term?[term]:parent?[parent]:[])) as {
     id:string;kind:'document'|'folder';title:string;parent_id:string|null
    }[];
    const access=await this.access.forReadSnapshot(userId,rows.map(row=>row.id));
    for(const row of rows){
      cursor=row.id;
      if(!validId(row.id)||!access.allows(row.id,'read'))continue;
      if(items.length===20)return {items,nextCursor:items.at(-1)!.id};
      const url=this.origin+(row.kind==='folder'?'/folders/':'/documents/')+encodeURIComponent(row.id);
      const item:ResourceMatch={id:row.id,title:row.title,url};
      if(folders){
       item.kind=row.kind;
       if(row.parent_id&&!paths.has(row.parent_id))paths.set(row.parent_id,
        (await folderBreadcrumbs(this.db,userId,row.parent_id,this.access)).map(folder=>folder.title));
       item.path=row.parent_id?paths.get(row.parent_id)??[]:[];
      }
      items.push(item);
    }
    if(rows.length<64)return {items,nextCursor:null};
   }
  });
 }

 private async eligible(userId:string,mfa:boolean){
  return Boolean(await this.db.prepare(`SELECT 1 FROM users WHERE id=? AND active=1 AND trashed_at IS NULL
    AND purged_at IS NULL ${mfa?'':"AND admin_role='member'"}`).get(userId));
 }

 async folder(userId:string|null,id:string,mfa=false):Promise<LinkedDocument>{
  if(!userId||!validId(id))return hidden();
  return readTransaction(this.db,async()=>{
   if(!await this.eligible(userId,mfa)||!await this.access.allows(userId,id,'read'))return hidden();
   const folder=await this.db.prepare(`SELECT r.parent_id,${folderName} AS title FROM resources r
    LEFT JOIN folder_names f ON f.resource_id=r.id LEFT JOIN provider_google_folders g ON g.resource_id=r.id
    WHERE r.id=? AND r.kind='folder' AND r.trashed=0 AND NOT EXISTS(SELECT 1 FROM resource_tombstones t WHERE t.resource_id=r.id)`).get(id) as {parent_id:string|null;title:string}|undefined;
   if(!folder)return hidden();
   return {...hidden(),id,title:folder.title,url:this.origin+'/folders/'+encodeURIComponent(id),kind:'folder',
    path:(await folderBreadcrumbs(this.db,userId,folder.parent_id,this.access)).map(entry=>entry.title),state:'available',access:'read'};
  });
 }

 async metadata(userId:string|null,id:string|null,memberOnly=false,includePath=false):Promise<LinkedDocument>{
  if(!userId||!id||!validId(id))return hidden();
  return (await readTransaction(this.db,async ()=>{
   // Keep the privilege check in the same snapshot as ACL evaluation. A concurrent
   // promotion cannot give an opaque token administrator rights without MFA.
   if(memberOnly&&!(await this.db.prepare("SELECT 1 FROM users WHERE id=? AND admin_role='member'").get(userId)))return hidden();
   if(!(await this.access.allowsMetadata(userId,id)))return hidden();
   const document=(await this.db.prepare(`SELECT d.title,r.parent_id,r.trashed,EXISTS(SELECT 1 FROM resource_tombstones t WHERE t.resource_id=d.id) AS deleted
    FROM documents d JOIN resources r ON r.id=d.id WHERE d.id=? AND NOT EXISTS(SELECT 1 FROM dashboard_local_file x WHERE d.id=x.document_id OR d.id=x.previous_document_id)`).get(id)) as {title:string;parent_id:string|null;trashed:number;deleted:number}|undefined;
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
   const path=includePath&&state==='available'
    ?(await folderBreadcrumbs(this.db,userId,document.parent_id,this.access)).map(entry=>entry.title):undefined;
   return {id,url:this.origin+'/documents/'+encodeURIComponent(id),title:state==='deleted'?null:document.title,state,
    ...(path?{kind:'document' as const,path}:{}),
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
