import { randomUUID } from 'node:crypto';
import { documentSaveTransaction, type Database } from './database.ts';
import { DocumentError } from './document-errors.ts';
import { BlobStore, type BlobRef } from './storage/blobs.ts';

type Intent = {
  version: 1;
  id: string;
  userId: string;
  documentId: string;
  revision: number;
  createdAt: number;
};
/** Separate from Office ingress and SaveJournal: direct requests have no replayable API receipt.
 * Namespaces are never swept on restart; ambiguous bytes remain available to an operator.
 */
export class DirectWriteIntents {
  private db: Database;
  private store: BlobStore;
  constructor(db: Database, store: BlobStore) {
    this.db = db;
    this.store = store;
  }
  async begin(userId: string, documentId: string, revision: number) {
    const intent: Intent = {
      version: 1,
      id: randomUUID(),
      userId,
      documentId,
      revision,
      createdAt: Date.now(),
    };
    const staging = await this.store.uploadStore(intent.id);
    const release = staging.claimIntent();
    if (!release) throw Error('DIRECT_WRITE_BUSY');
    try {
      await staging.writeIntent(intent);
    } catch (error) {
      release();
      throw error;
    }
    return { intent, staging, release };
  }
  /** Create and save use the same durable boundary. No transaction spans upload I/O. */
  async write<T>(
    target: Pick<Intent, 'userId' | 'documentId' | 'revision'>,
    source: AsyncIterable<Uint8Array>,
    options: { maxBytes: number; signal?: AbortSignal },
    commit: (blob: BlobRef) => Promise<T>,
  ): Promise<T> {
    const { userId, documentId, revision } = target;
    const { intent, staging, release } = await this.begin(userId, documentId, revision);
    try {
      const blob = await staging.put(source, options);
      try {
        await this.store.adopt(staging, blob, { signal: options.signal });
        const receipt = await commit(blob);
        await this.complete(intent);
        return receipt;
      } catch (error) {
        return await this.failed(intent, blob, error);
      }
    } finally {
      release();
    }
  }

  async recover(intent: Intent, blob: BlobRef, reason = 'SAVE_FAILED') {
    await documentSaveTransaction(this.db, intent.documentId, async () => {
      const committed = (await this.db
        .prepare('SELECT digest,size FROM document_versions WHERE document_id=? AND revision=?')
        .get(intent.documentId, intent.revision)) as BlobRef | undefined;
      if (committed?.digest === blob.digest && committed.size === blob.size) return;
      const document = await this.db.prepare('SELECT id FROM documents WHERE id=?').get(intent.documentId);
      const author = await this.db.prepare('SELECT id FROM users WHERE id=?').get(intent.userId);
      await this.db
        .prepare(
          `INSERT INTO recovery_copies(id,document_id,intended_document_id,author_id,digest,size,reason,created_at)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
        )
        .run(
          intent.id,
          document ? intent.documentId : null,
          intent.documentId,
          author ? intent.userId : null,
          blob.digest,
          blob.size,
          reason,
          intent.createdAt,
        );
      const stored = await this.db
        .prepare('SELECT intended_document_id,digest,size FROM recovery_copies WHERE id=?')
        .get(intent.id);
      if (
        stored?.intended_document_id !== intent.documentId ||
        stored.digest !== blob.digest ||
        stored.size !== blob.size
      )
        throw Error('DIRECT_WRITE_RECOVERY_CONFLICT');
    });
  }
  async failed(intent: Intent, blob: BlobRef, error: unknown): Promise<never> {
    const reason = error instanceof DocumentError ? error.code : 'SAVE_FAILED';
    // DB unavailability must not erase the durable filesystem recovery handle.
    try {
      if (await this.store.verify(blob)) await this.recover(intent, blob, reason);
    } catch {
      /* Startup retries from the durable namespace. */
    }
    throw new DocumentError(reason, intent.id);
  }
  async complete(intent: Intent) {
    // A cleanup failure after commit must never turn a successful write into a failed save.
    await this.store.removeUpload(intent.id).catch(() => {});
  }
  async reconcile() {
    let recovered = 0;
    for await (const id of this.store.uploadNamespaces()) {
      const staging = await this.store.existingUploadStore(id);
      if (!staging) continue;
      if ((await staging.readIntent()) === null) continue; // Office/upload namespaces belong to their own journals.
      const release = staging.claimIntent();
      if (!release) continue; // Another web process still owns this request.
      try {
        // A different worker may have finished between the optimistic read and the claim.
        const value = await staging.readIntent();
        if (value === null) continue;
        const intent = value as Intent;
        if (
          intent.version !== 1 ||
          intent.id !== id ||
          typeof intent.userId !== 'string' ||
          typeof intent.documentId !== 'string' ||
          !Number.isSafeInteger(intent.revision) ||
          intent.revision < 1 ||
          !Number.isSafeInteger(intent.createdAt)
        )
          throw Error('INVALID_DIRECT_WRITE_INTENT');
        let complete: BlobRef | undefined;
        for await (const blob of staging.completedBlobs()) {
          if (complete) throw Error('AMBIGUOUS_DIRECT_WRITE_PAYLOAD');
          complete = blob;
        }
        if (!complete) continue; // Retain interrupted streams, never publish partial data.
        if (!(await staging.verify(complete))) throw Error('INVALID_DIRECT_WRITE_PAYLOAD');
        await this.store.adopt(staging, complete);
        await this.recover(intent, complete);
        // A crash before this rename is safe. The stable intent ID makes the DB step idempotent.
        await staging.resolveIntent();
        recovered++;
      } finally {
        release();
      }
    }
    return recovered;
  }
}
