import type {Database} from '../database.ts';
/** Durable source-version conflict evidence for the current baseline, not a failed probe.
 * Cached metadata only: no credentials/provider IO, permission changes or implicit resolution.
 * Discarding a private copy does not resolve the original; accepted-baseline changes do.
 * Older connection/binding/baseline receipts cannot fence a newly accepted original. */
export async function hasIncomingSourceConflict(db:Database,documentId:string):Promise<boolean>{
 // A conditional delivery can discover divergence before the next incoming read.
 // Fence editors immediately using that durable outcome; transport failures and
 // attempts against an older accepted baseline do not prove an external edit.
 if((await db.prepare(`SELECT 1 FROM provider_source_bindings b
  JOIN provider_connections c ON c.id=b.connection_id AND c.enabled=1
  JOIN provider_delivery_attempts a ON a.document_id=b.document_id
   AND a.connection_revision=c.revision AND a.binding_generation=b.generation
   AND a.baseline=b.fingerprint AND a.base_revision=b.confirmed_revision
  WHERE b.document_id=? AND a.state IN ('conflict','unknown') AND a.error_code='PROVIDER_CONFLICT' LIMIT 1`).get(documentId)))return true;
 return !!(await db.prepare(`SELECT 1 FROM provider_source_bindings b
  JOIN provider_connections c ON c.id=b.connection_id AND c.enabled=1
  JOIN provider_ingress_snapshots s ON s.document_id=b.document_id AND s.connection_id=b.connection_id
   AND s.connection_revision=c.revision AND s.binding_generation=b.generation AND s.base_fingerprint=b.fingerprint
  WHERE b.document_id=? AND s.state IN ('staged','conflict','discarding','discarded') AND s.digest IS NOT NULL
   AND s.observed_fingerprint!=b.fingerprint
   AND NOT(c.provider='google' AND EXISTS(SELECT 1 FROM provider_ingress_snapshots accepted
    WHERE accepted.document_id=s.document_id AND accepted.generation>s.generation AND accepted.state='applied'
     AND accepted.connection_id=b.connection_id AND accepted.connection_revision=c.revision AND accepted.binding_generation=b.generation
     AND accepted.observed_fingerprint=b.fingerprint)) LIMIT 1`).get(documentId));
}
