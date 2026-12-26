import type {Database} from './database.ts';
import {AccessService} from './access.ts';

export type ResourceBreadcrumb = {id:string;title:string};

/** Return readable folder ancestors only; never expose a denied folder's name or ID. */
export async function folderBreadcrumbs(db:Database,userId:string,parentId:string|null,access:Pick<AccessService,'allows'>=new AccessService(db)):Promise<ResourceBreadcrumb[]>{
  const breadcrumbs:ResourceBreadcrumb[]=[];
  const visited=new Set<string>();
  let ancestor=parentId;
  const folder=db.prepare(`SELECT r.parent_id AS "parentId",COALESCE(f.name,g.title,'Folder') AS title
    FROM resources r LEFT JOIN folder_names f ON f.resource_id=r.id
    LEFT JOIN provider_google_folders g ON g.resource_id=r.id
    WHERE r.id=? AND r.kind='folder' AND r.trashed=0`);
  while(ancestor!==null&&visited.size<32&&!visited.has(ancestor)){
    visited.add(ancestor);
    const row=(await folder.get(ancestor)) as {parentId:string|null;title:string}|undefined;
    if(!row)break;
    if((await access.allows(userId,ancestor,'read')))breadcrumbs.unshift({id:ancestor,title:row.title});
    ancestor=row.parentId;
  }
  return breadcrumbs;
}

export async function documentBreadcrumbs(db:Database,userId:string,documentId:string,access=new AccessService(db)):Promise<ResourceBreadcrumb[]>{
  if(!(await access.allows(userId,documentId,'read')))return [];
  const row=(await db.prepare("SELECT parent_id AS \"parentId\" FROM resources WHERE id=? AND kind='document' AND trashed=0").get(documentId)) as {parentId:string|null}|undefined;
  return row?(await folderBreadcrumbs(db,userId,row.parentId,access)):[];
}
