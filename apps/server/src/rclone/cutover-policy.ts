import {transaction,type Database} from '../database.ts';
import {ProviderError} from '../providers/adapter.ts';
export function officeOnly(db:Database,connectionId:string):boolean {
 return Boolean(db.prepare('SELECT 1 FROM rclone_cutovers WHERE connection_id=?').get(connectionId));
}
const visibilityQueries=new WeakMap<Database,ReturnType<Database['prepare']>>();
/** Server-side visibility, shared by every ACL-protected read and write, including admins. */
export function hiddenByCutover(db:Database,documentId:string):boolean {
 let query=visibilityQueries.get(db);
 if(!query){query=db.prepare(`SELECT 1 FROM provider_source_bindings b
 JOIN rclone_cutovers c ON c.connection_id=b.connection_id
 WHERE b.document_id=? AND (b.fingerprint LIKE '["rclone-drive-native-v1",%'
 OR EXISTS(SELECT 1 FROM rclone_native_migrations m JOIN rclone_cutover_exclusions x
 ON x.connection_id=m.connection_id AND x.original_reference=m.original_reference
 WHERE m.document_id=b.document_id))`);visibilityQueries.set(db,query);}
 return Boolean(query.get(documentId));
}
/** Trusted CLI boundary; callers must validate a fresh complete cutover report first. */
export function activateOfficeOnly(db:Database,connectionId:string,now=Date.now()):void {
 transaction(db,()=>{
  if(!db.prepare('SELECT 1 FROM rclone_drive_mounts m JOIN provider_connections c ON c.id=m.connection_id WHERE m.connection_id=? AND c.enabled=1').get(connectionId))throw new ProviderError('PROVIDER_CONFIG_CHANGED');
  if(officeOnly(db,connectionId))return;
  if(db.prepare("SELECT 1 FROM worker_slots WHERE name IN ('provider-source','native-migration') AND lease_until>?").get(now))throw new ProviderError('PROVIDER_CONFLICT');
  if(db.prepare(`SELECT 1 FROM office_sessions s JOIN provider_source_bindings b ON b.document_id=s.document_id
   WHERE b.connection_id=? AND s.superseded=0 AND (s.expires_at>? OR s.pending_operation_id IS NOT NULL)`).get(connectionId,now))throw new ProviderError('PROVIDER_CONFLICT');
  db.prepare('INSERT INTO rclone_cutovers VALUES(?,?)').run(connectionId,now);
  db.prepare('DELETE FROM rclone_native_queue WHERE document_id IN(SELECT document_id FROM provider_source_bindings WHERE connection_id=?)').run(connectionId);

 });
}
