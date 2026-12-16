import {PostgresJobQueue} from './jobs.ts';
import {DocumentError} from '../document-errors.ts';
import type {PgConnection} from './document-metadata.ts';
import type {BlobRef} from '../storage/blobs.ts';

/** Called inside the accepted-source transaction after access, Office and delivery checks. */
export async function stagePreparedVersion(db: PgConnection, documentId: string, baseRevision: number,
  author: string, blob: BlobRef, converterVersion: string, now: number) {
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0 || !Number.isSafeInteger(baseRevision+1) ||
      !Number.isSafeInteger(blob.size) || blob.size < 0 || !/^[a-f0-9]{64}$/.test(blob.digest) ||
      !converterVersion || converterVersion.length > 128 || !Number.isSafeInteger(now) || now < 0)
    throw new DocumentError('INVALID_REQUEST');

  const revision = baseRevision + 1;
  const updated = await db.query(`UPDATE documents SET local_revision=$3,preview_generation=preview_generation+1
    WHERE id=$1 AND local_revision=$2 RETURNING preview_generation`, [documentId,baseRevision,revision]);
  if (!updated.rowCount) throw new DocumentError('CONFLICT');
  await db.query(`INSERT INTO document_versions(document_id,revision,digest,size,author_id,created_at)
    VALUES($1,$2,$3,$4,$5,GREATEST($6::bigint,COALESCE((SELECT max(created_at)+1 FROM document_versions WHERE document_id=$1),$6)))`,
  [documentId,revision,blob.digest,blob.size,author,now]);

  const jobId = await new PostgresJobQueue(db).enqueue({kind:'preview.prepare',
    key:[documentId,revision,updated.rows[0].preview_generation].join(':'),payload:{documentId,revision,converterVersion}},now);
  await db.query('UPDATE documents SET preview_job_id=$2 WHERE id=$1',[documentId,jobId]);
  return {revision,jobId};
}
