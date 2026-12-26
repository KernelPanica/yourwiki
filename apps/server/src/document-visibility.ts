import type {Database} from './database.ts';

/** Unpublished-source admission for the current resource (r), document (d) and viewer (u). */
export const documentSourceAdmissionSql = `r.owner_id=u.id OR u.admin_role<>'member'
 OR EXISTS(SELECT 1 FROM provider_source_bindings b JOIN provider_connections c ON c.id=b.connection_id
 WHERE b.document_id=d.id AND b.confirmed_revision>=d.local_revision AND c.enabled=1)
 OR EXISTS(SELECT 1 FROM dashboard_local_file x WHERE x.document_id=d.id)`;

/** Call after the local read ACL check. Preview generation is not source admission.
 * Unpublished local drafts remain private; confirmed remote sources are already
 * admitted to the shared library and must not vanish after conversion errors. */
export async function documentSourceVisible(db:Database,userId:string,id:string,published:number|null){
 if(published!==null)return true;
 const row=(await db.prepare(`SELECT (${documentSourceAdmissionSql}) AS visible
 FROM documents d JOIN resources r ON r.id=d.id JOIN users u ON u.id=? WHERE d.id=?`).get(userId,id)) as {visible:number}|undefined;
 return Boolean(row?.visible);
}
