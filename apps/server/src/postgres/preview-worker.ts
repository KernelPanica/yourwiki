import {setTimeout as delay} from 'node:timers/promises';
import {DocumentError} from '../document-errors.ts';
import type {BlobStore} from '../storage/blobs.ts';
import {convert, ConversionError, type ConversionOptions} from '../worker/conversion.ts';
import type {PgPool} from './document-metadata.ts';
import {PostgresJobQueue} from './jobs.ts';
import {publishPostgresPreview} from './preview-publication.ts';

export interface PreviewWorkerPool extends PgPool {
  query(sql: string, values: unknown[]): Promise<{rows: Record<string, unknown>[]; rowCount: number | null}>;
}
export interface PostgresWorkerOptions extends ConversionOptions {leaseMs?: number}

/** Native PostgreSQL prepared-source worker; each process converts one job at a time. */
export class PostgresPreviewWorker {
  private pool: PreviewWorkerPool;
  private store: BlobStore;
  private options: PostgresWorkerOptions;
  private queue: PostgresJobQueue;
  private busy = false;

  constructor(pool: PreviewWorkerPool, store: BlobStore, options: PostgresWorkerOptions = {}) {
    for (const key of ['textLimit', 'outputLimit', 'timeoutMs', 'leaseMs'] as const) {
      const value = options[key];
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) throw new Error('Invalid worker option: ' + key);
    }
    if (options.leaseMs !== undefined && (options.leaseMs < 30 || options.leaseMs > 3600_000)) throw new Error('Invalid worker lease');
    this.pool = pool; this.store = store; this.options = options; this.queue = new PostgresJobQueue(pool);
  }

  async runOnce(signal?: AbortSignal): Promise<'idle' | 'published' | 'superseded' | 'failed' | 'interrupted'> {
    if (this.busy) throw new Error('Worker is already running');
    signal?.throwIfAborted();
    // Reserve the instance before awaiting the claim so concurrent callers cannot double-claim.
    this.busy = true;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, {once: true});
    let heartbeat: Awaited<ReturnType<typeof setInterval>> | undefined;
    let renewing: Promise<void> | undefined;
    const leaseMs = this.options.leaseMs ?? 30_000;
    try {
      const claim = await this.queue.claim(Date.now(), leaseMs, 'preview.prepare');
      if (!claim) return 'idle';
      if (signal?.aborted) abort();
      heartbeat = setInterval(async () => {
        // Never overlap database renewals or leave rejected promises unobserved.
        if (renewing || controller.signal.aborted) return;
        renewing = this.queue.renew(claim, Date.now(), leaseMs)
          .then(owned => {if (!owned) abort();}, abort)
          .finally(() => {renewing = undefined;});
      }, Math.floor(leaseMs / 3));
      try {
        controller.signal.throwIfAborted();
        const {documentId, revision, converterVersion} = claim.payload;
        if (typeof documentId !== 'string' || !documentId || !Number.isSafeInteger(revision) || (revision as number) < 1)
          throw new ConversionError('INVALID_PREVIEW_JOB');
        if (converterVersion !== 'preview-v1' && converterVersion !== 'preview-v2') throw new ConversionError('CONVERTER_UNAVAILABLE');
        const row = (await this.pool.query(`SELECT v.digest,v.size,d.format,d.local_revision,d.preview_job_id,r.trashed
          FROM documents d JOIN document_versions v ON v.document_id=d.id AND v.revision=$2
          JOIN resources r ON r.id=d.id WHERE d.id=$1`, [documentId, revision])).rows[0];
        controller.signal.throwIfAborted();
        if (!row || row.trashed || Number(row.local_revision) !== revision || row.preview_job_id !== claim.id) {
          if (!await this.queue.complete(claim)) throw new DocumentError('LEASE_LOST');
          return 'superseded';
        }
        const source = {digest: String(row.digest), size: Number(row.size)};
        const result = await convert(this.store, source, String(row.format), controller.signal,
          {...this.options, nativeMarkdown: converterVersion === 'preview-v2'});
        controller.signal.throwIfAborted();
        return await publishPostgresPreview(this.pool, this.store, claim, {schemaVersion: 1,
          documentId, revision: revision as number, sourceDigest: source.digest, converterVersion, ...result});
      } catch (error) {
        if (controller.signal.aborted) {
          await this.queue.fail(claim, 'CONVERSION_INTERRUPTED', Date.now(), 0);
          return 'interrupted';
        }
        if (error instanceof DocumentError && error.code === 'LEASE_LOST') return 'interrupted';
        if (error instanceof ConversionError && error.terminal) await this.queue.reject(claim, error.code);
        else await this.queue.fail(claim, error instanceof ConversionError ? error.code : 'CONVERSION_FAILED',
          Date.now(), Math.min(300_000, 1000 * 2 ** claim.attempts));
        return 'failed';
      }
    } finally {
      clearInterval(heartbeat);
      await renewing;
      signal?.removeEventListener('abort', abort);
      this.busy = false;
    }
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const result = await this.runOnce(signal);
      if (result === 'idle') {
        try {await delay(250, undefined, {signal});}
        catch (error) {if (!signal.aborted) throw error;}
      }
    }
  }
}
