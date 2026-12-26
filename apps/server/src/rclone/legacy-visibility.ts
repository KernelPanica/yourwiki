import type {Database} from '../database.ts';
// Existing visibility restrictions survive removal of the Google-to-Office tooling.
const visibilityQueries=new WeakMap<Database,Awaited<ReturnType<Database['prepare']>>>();
const hiddenCondition=`(b.fingerprint LIKE '["rclone-drive-native-v1",%'
 OR EXISTS(SELECT 1 FROM rclone_native_migrations m JOIN rclone_cutover_exclusions x
 ON x.connection_id=m.connection_id AND x.original_reference=m.original_reference
 WHERE m.document_id=b.document_id))`;
/** Server-side visibility, shared by every ACL-protected read and write, including admins. */
export async function hiddenByCutover(db:Database,documentId:string):Promise<boolean> {
 let query=visibilityQueries.get(db);
 if(!query){query=db.prepare(`SELECT 1 FROM provider_source_bindings b
 JOIN rclone_cutovers c ON c.connection_id=b.connection_id
 WHERE b.document_id=? AND ${hiddenCondition}`);visibilityQueries.set(db,query);}
 return Boolean((await query.get(documentId)));
}
/** Batch the same target-only visibility rule within an existing metadata snapshot. */
export async function hiddenByCutoverMany(db:Database,documentIds:readonly string[]):Promise<Set<string>> {
 if(!documentIds.length)return new Set();
 const selectedIds='dialect' in db&&db.dialect==='postgres'
  ? 'jsonb_array_elements_text(CAST(? AS jsonb)) AS selected_ids(value)'
  : 'json_each(?)';
 const rows=(await db.prepare(`SELECT DISTINCT b.document_id FROM provider_source_bindings b
 JOIN rclone_cutovers c ON c.connection_id=b.connection_id
 WHERE b.document_id IN(SELECT value FROM ${selectedIds}) AND ${hiddenCondition}`)
  .all(JSON.stringify([...new Set(documentIds)]))) as {document_id:string}[];
 return new Set(rows.map(row=>row.document_id));
}
