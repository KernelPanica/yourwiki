import {IdlePoll} from '../idle-poll.ts';
import {HistoryPreviews} from '../history-previews.ts';
import { randomUUID } from 'node:crypto';
import { transaction } from '../database.ts';
import type { Database } from '../database.ts';
import type { BlobStore, BlobRef } from '../storage/blobs.ts';
import { DocumentService, DocumentError } from '../documents.ts';
import { JobQueue } from '../jobs.ts';
import { convert, ConversionError } from './conversion.ts';
import type { ConversionOptions } from './conversion.ts';
import { setTimeout as delay } from 'node:timers/promises';

export interface WorkerOptions extends ConversionOptions { leaseMs?: number }
/** A dedicated process executes one conversion at a time. */
export class PreviewWorker {
  private db: Database; private store: BlobStore; private queue: JobQueue; private documents: DocumentService;
  private historical: HistoryPreviews;
  private options: WorkerOptions; private busy = false;
  constructor(db: Database, store: BlobStore, options: WorkerOptions = {}) {
    this.db = db; this.store = store; this.queue = new JobQueue(db); this.documents = new DocumentService(db, store);this.historical=new HistoryPreviews(db,store);
    for (const key of ['textLimit','outputLimit','timeoutMs','leaseMs'] as const) {
      const value = options[key];
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) throw new Error('Invalid worker option: ' + key);
    }
    if (options.leaseMs !== undefined && (options.leaseMs < 30 || options.leaseMs > 3600_000)) throw new Error('Invalid worker lease');
    this.options = options;
  }
  async runOnce(signal?: AbortSignal): Promise<'idle' | 'published' | 'superseded' | 'failed' | 'interrupted'> {
    if (this.busy) throw new Error('Worker is already running');
    signal?.throwIfAborted();
    const leaseMs = this.options.leaseMs ?? 30_000;
    // A negative preflight may defer new work by one bounded poll only.
    if ((await this.db.prepare("SELECT 1 FROM worker_slots WHERE name='preview' AND lease_until>?").get(Date.now())) ||
        !(await this.queue.hasPending(Date.now(), ['preview.prepare','history.preview']))) return 'idle';
    const slotToken = randomUUID();
    const claim = (await transaction(this.db, async () => {
      const now = Date.now();
      const occupied = (await this.db.prepare("SELECT 1 FROM worker_slots WHERE name='preview' AND lease_until>?").get(now));
      if (occupied) return null;
      const job = (await this.queue.claim(now, leaseMs, ['preview.prepare','history.preview']));
      if (!job) return null;
      (await this.db.prepare("INSERT INTO worker_slots(name,token,lease_until) VALUES('preview',?,?) ON CONFLICT(name) DO UPDATE SET token=excluded.token,lease_until=excluded.lease_until").run(slotToken, now + leaseMs));
      return job;
    }));
    if (!claim) return 'idle';
    this.busy = true;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const heartbeat = setInterval(async () => {
      try {
        const renewed = (await transaction(this.db, async () => {
          const now = Date.now();
          if (!(await this.queue.owns(claim, now))) return false;
          const changed = (await this.db.prepare("UPDATE worker_slots SET lease_until=? WHERE name='preview' AND token=? AND lease_until>?").run(now + leaseMs, slotToken, now)).changes;
          return changed === 1 && (await this.queue.renew(claim, now, leaseMs));
        }));
        if (!renewed) abort();
      } catch { abort(); }
    }, Math.floor(leaseMs / 3));
    try {
      if(claim.kind==='history.preview')return await this.historical.prepare(claim,controller.signal,this.options,async ()=>{if(!(await this.queue.owns(claim))||!(await this.db.prepare("SELECT 1 FROM worker_slots WHERE name='preview' AND token=? AND lease_until>?").get(slotToken,Date.now())))throw new DocumentError('HISTORY_PREVIEW_LEASE_LOST');});
      const { documentId, revision, converterVersion } = claim.payload;
      if (typeof documentId !== 'string' || !Number.isSafeInteger(revision) || (revision as number) < 1) throw new ConversionError('INVALID_PREVIEW_JOB');
      if (converterVersion !== 'preview-v1'&&converterVersion !== 'preview-v2') throw new ConversionError('CONVERTER_UNAVAILABLE');
      const row = (await this.db.prepare(`SELECT v.digest,v.size,d.format,d.local_revision,d.preview_job_id,r.trashed
        FROM documents d JOIN document_versions v ON v.document_id=d.id AND v.revision=? JOIN resources r ON r.id=d.id WHERE d.id=?`).get(revision, documentId)) as
        (BlobRef & { format: string; local_revision: number; preview_job_id: string; trashed: number }) | undefined;
      if (!row || row.trashed || row.local_revision !== revision || row.preview_job_id !== claim.id) {
        if (!(await this.queue.complete(claim))) throw new DocumentError('LEASE_LOST');
        return 'superseded';
      }
      const result = await convert(this.store, row, row.format, controller.signal, {...this.options,nativeMarkdown:converterVersion==='preview-v2'});
      controller.signal.throwIfAborted();
      return await this.documents.publish(claim, { schemaVersion: 1, documentId, revision: revision as number, sourceDigest: row.digest, converterVersion, ...result });
    } catch (error) {
      if (controller.signal.aborted) {
        (await this.queue.fail(claim, 'CONVERSION_INTERRUPTED', Date.now(), 0));
        return 'interrupted';
      }
      if(claim.kind==='history.preview'&&error instanceof DocumentError){(await this.queue.reject(claim,error.code));return 'failed';}
      if (error instanceof ConversionError && error.terminal) (await this.queue.reject(claim, error.code));
      else (await this.queue.fail(claim, error instanceof ConversionError ? error.code : 'CONVERSION_FAILED', Date.now(), Math.min(300_000, 1000 * 2 ** claim.attempts)));
      return 'failed';
    } finally {
      clearInterval(heartbeat); signal?.removeEventListener('abort', abort);
      this.busy = false;
      (await this.db.prepare("DELETE FROM worker_slots WHERE name='preview' AND token=?").run(slotToken));
    }
  }
  async run(signal: AbortSignal): Promise<void> {
    const idle = new IdlePoll();
    while (!signal.aborted) {
      let result: Awaited<Awaited<ReturnType<PreviewWorker['runOnce']>>>;
      try { result = await this.runOnce(signal); }
      catch (error) {
        if (signal.aborted) return;
        // A failed BEGIN IMMEDIATE has not claimed a job. Yield before retrying.
        if (!this.busy && error && typeof error === 'object' && 'code' in error && error.code === 'SQLITE_BUSY') {
          try { await delay(250, undefined, {signal}); } catch { if (!signal.aborted) throw error; }
          continue;
        }
        throw error;
      }
      const waitMs = idle.next(result === 'idle');
      if (waitMs) { try { await delay(waitMs, undefined, { signal }); } catch { if (!signal.aborted) throw new Error('Worker polling failed'); } }
    }
  }
}
