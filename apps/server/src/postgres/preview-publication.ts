import {DocumentError} from '../document-errors.ts';
import {snapshotManifest,storeVerifiedManifest,type PreviewManifest} from '../preview-manifest.ts';
import type {BlobStore} from '../storage/blobs.ts';
import type {ClaimedJob} from '../jobs.ts';
import type {PgPool,PgConnection} from './document-metadata.ts';
import {PostgresJobQueue} from './jobs.ts';

async function verifyClaim(db: PgConnection, claim: ClaimedJob, manifest: PreviewManifest, now: number) {
  const result = await db.query(`SELECT kind,payload FROM jobs WHERE id=$1 AND lease_token=$2
    AND state='running' AND lease_until>$3`, [claim.id,claim.token,now]);
  if (!result.rowCount) throw new DocumentError('LEASE_LOST');
  const job = result.rows[0];
  const payload = job.payload as Record<string,unknown>;
  if (job.kind !== 'preview.prepare' || payload.documentId !== manifest.documentId ||
      payload.revision !== manifest.revision || payload.converterVersion !== manifest.converterVersion)
    throw new DocumentError('INVALID_PREVIEW');
}

export async function publishPostgresPreview(pool: PgPool, store: BlobStore, claim: ClaimedJob, value: PreviewManifest, clock = Date.now) {
  const manifest = snapshotManifest(value);
  const params = [manifest.documentId, manifest.revision];
  const client = await pool.connect();
  let source;
  try {
    await verifyClaim(client,claim,manifest,clock());
    const row = (await client.query('SELECT digest,size FROM document_versions WHERE document_id=$1 AND revision=$2', params)).rows[0];
    source = row && {digest:String(row.digest),size:Number(row.size)};
  } finally { client.release(); }
  if (!source) throw new DocumentError('INVALID_PREVIEW');
  const ref = await storeVerifiedManifest(store,source,manifest);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const doc = (await db.query(`SELECT d.local_revision,d.preview_job_id,r.trashed FROM documents d
      JOIN resources r ON r.id=d.id WHERE d.id=$1 FOR UPDATE OF d,r`, [manifest.documentId])).rows[0];
    await verifyClaim(db,claim,manifest,clock());
    const current = doc && !doc.trashed && Number(doc.local_revision) === manifest.revision && doc.preview_job_id === claim.id;
    if (current) {
      const confirmed = await db.query(`SELECT 1 FROM document_versions
        WHERE document_id=$1 AND revision=$2 AND digest=$3 AND size=$4 FOR SHARE`,
      [manifest.documentId,manifest.revision,source.digest,source.size]);
      if (!confirmed.rowCount) throw new DocumentError('INVALID_PREVIEW');
      const row = [manifest.documentId,manifest.revision,ref.digest,manifest.converterVersion,clock()];
      await db.query(`INSERT INTO preview_manifests(document_id,revision,manifest_digest,converter_version,created_at)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(manifest_digest) DO NOTHING`, row);
      await db.query(`INSERT INTO previews(document_id,revision,manifest_digest,converter_version,created_at)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(document_id,revision) DO UPDATE SET manifest_digest=excluded.manifest_digest,
        converter_version=excluded.converter_version,created_at=excluded.created_at`,row);
      await db.query('UPDATE documents SET published_revision=$2 WHERE id=$1',params);
      await db.query("INSERT INTO events(kind,document_id,payload,created_at) VALUES('preview.published',$1,$2,$3)",
        [manifest.documentId,{documentId:manifest.documentId, revision:manifest.revision, manifestDigest:ref.digest, converterVersion:manifest.converterVersion},clock()]);
    }
    if (!await new PostgresJobQueue(db).complete(claim,clock())) throw new DocumentError('LEASE_LOST');
    await db.query('COMMIT');
    return current ? 'published' : 'superseded';
  } catch (error) {
    try { await db.query('ROLLBACK'); } catch { /* Preserve original transaction error. */ }
    throw error;
  } finally { db.release(); }
}
