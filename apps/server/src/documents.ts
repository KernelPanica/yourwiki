import {repositorySql} from './repository-sql.ts';
import {DirectWriteIntents} from './direct-write-intents.ts';
import {documentSourceVisible} from './document-visibility.ts';
import {queueGoogleStorageExport} from './providers/google-storage-export.ts';
import {stagePreviewRequest} from './preview-request.ts';
import {requestSourceDelivery,assertSourceDeliveryWritable} from './providers/delivery-requests.ts';
import {DocumentError} from './document-errors.ts';
import {captureSourceHistory} from './history-capture.ts';
import {officeWriteAllowed} from './office/fence.ts';
import {hasIncomingSourceConflict} from './providers/source-conflict.ts';
import { randomUUID } from 'node:crypto';
import { AccessService } from './access.ts';
import { transaction, documentSaveTransaction } from './database.ts';
import type { Database } from './database.ts';
import { JobQueue } from './jobs.ts';
import type { ClaimedJob } from './jobs.ts';
import type { BlobRef, BlobStore } from './storage/blobs.ts';

import {snapshotManifest, storeVerifiedManifest, type PreviewManifest} from './preview-manifest.ts';
export type {PreviewArtifact, PreviewManifest} from './preview-manifest.ts';
export {DocumentError} from './document-errors.ts';
type Doc = { id: string; title: string; format: string; local_revision: number; published_revision: number | null; provider_revision: number | null };
type Actor = { active: number; admin_role: string };
type CreateInput = { localOnly?:boolean; userId: string; parentId: string | null; groupId?: string; title: string; format: string; signal?: AbortSignal };
type SaveInput = { officeSessionId?: string; userId: string; documentId: string; baseRevision: number; signal?: AbortSignal };

export class DocumentService {
  private db: Database; private store: BlobStore; private queue: JobQueue; private access: AccessService;
  private clock: () => number; private maxBytes: number; private converterVersion: string;
  constructor(db: Database, store: BlobStore, options: { clock?: () => number; maxBytes?: number; converterVersion?: string } = {}) {
    this.db = db; this.store = store; this.clock = options.clock ?? Date.now;
    this.maxBytes = options.maxBytes ?? 4 * 1024 ** 3;
    this.converterVersion = options.converterVersion ?? 'preview-v2';
    if (!this.converterVersion || this.converterVersion.length > 128) throw new Error('Invalid converter version');
    this.queue = new JobQueue(db); this.access = new AccessService(db);
  }

  private async actor(userId: string): Promise<Actor> {
    const actor = (await this.db.prepare('SELECT active,admin_role FROM users WHERE id=?').get(userId)) as Actor | undefined;
    if (!actor?.active) throw new DocumentError('ACCESS_DENIED');
    return actor;
  }
  private async destination(input: CreateInput): Promise<string> {
    const actor = (await this.actor(input.userId));
    if (input.parentId !== null) {
      const parent = (await this.db.prepare('SELECT kind,group_id FROM resources WHERE id=?').get(input.parentId)) as { kind: string; group_id: string } | undefined;
      if (!parent || parent.kind !== 'folder' || !(await this.access.allows(input.userId, input.parentId, 'read'))) throw new DocumentError('NOT_FOUND');
      if (!(await this.access.allows(input.userId, input.parentId, 'write'))) throw new DocumentError('ACCESS_DENIED');
      return parent.group_id;
    }
    if (!input.groupId || !(await this.db.prepare('SELECT id FROM groups WHERE id=? AND trashed_at IS NULL AND purged_at IS NULL').get(input.groupId))) throw new DocumentError('ACCESS_DENIED');
    if (actor.admin_role === 'member' && !(await this.db.prepare('SELECT user_id FROM memberships WHERE user_id=? AND group_id=?').get(input.userId, input.groupId))) throw new DocumentError('ACCESS_DENIED');
    return input.groupId;
  }
  private async draftVisible(userId: string, documentId: string, published: number | null): Promise<boolean> {
    return (await documentSourceVisible(this.db,userId,documentId,published));
  }
  private async writable(input: SaveInput): Promise<Doc> {
    const doc = (await this.db.prepare('SELECT * FROM documents WHERE id=?').get(input.documentId)) as Doc | undefined;
    if (!doc || !(await this.access.allows(input.userId, input.documentId, 'read')) || !(await this.draftVisible(input.userId, doc.id, doc.published_revision))) throw new DocumentError('NOT_FOUND');
    if (!(await this.access.allows(input.userId, input.documentId, 'write'))) throw new DocumentError('ACCESS_DENIED');
    if (doc.local_revision !== input.baseRevision) throw new DocumentError('CONFLICT');
    (await assertSourceDeliveryWritable(this.db,doc.id,this.clock()));
    if(input.officeSessionId&&(await hasIncomingSourceConflict(this.db,doc.id)))throw new DocumentError('CONFLICT');
    if (!(await officeWriteAllowed(this.db,doc.id,input.officeSessionId,this.clock()))) throw new DocumentError('OFFICE_ACTIVE');
    return doc;
  }
  private async stageVersion(id: string, revision: number, userId: string, blob: BlobRef): Promise<void> {
    // Collabora uses LastModifiedTime as a save precondition. Keep it unique
    // even when saves share one millisecond or the system clock moves back.
    const previous = (await this.db.prepare('SELECT created_at FROM document_versions WHERE document_id=? ORDER BY revision DESC LIMIT 1').get(id)) as {created_at:number} | undefined;
    const now = previous ? Math.max(this.clock(), previous.created_at + 1) : this.clock();
    (await captureSourceHistory(this.db,id,userId,blob.digest,now));
    (await this.db.prepare('INSERT INTO document_versions(document_id,revision,digest,size,author_id,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, revision, blob.digest, blob.size, userId, now));
    (await this.db.prepare('UPDATE documents SET local_revision=? WHERE id=?').run(revision, id));
    (await requestSourceDelivery(this.db,id,revision,now));
  }
  private async stagePreview(id: string, revision: number): Promise<string> {
    return (await stagePreviewRequest(this.db,id,revision,this.converterVersion,this.clock()));
  }

  async requestPreview(userId: string, documentId: string): Promise<{ jobId: string }> {
    return (await documentSaveTransaction(this.db, documentId, async () => {
      const row = (await this.db.prepare('SELECT local_revision,published_revision FROM documents WHERE id=?').get(documentId)) as { local_revision: number; published_revision: number | null } | undefined;
      if (!row || !(await this.access.allows(userId, documentId, 'read')) || !(await this.draftVisible(userId, documentId, row.published_revision))) throw new DocumentError('NOT_FOUND');
      if (!(await this.access.allows(userId, documentId, 'write'))) throw new DocumentError('ACCESS_DENIED');
      return { jobId: (await this.stagePreview(documentId, row.local_revision)) };
    }));
  }

  async checkCreate(input: CreateInput): Promise<void> {
    const title = input.title.trim();
    if (!title || title.length > 200 || /[\x00-\x1f]/.test(title) || !/^[a-z0-9][a-z0-9.-]{0,31}$/.test(input.format)) throw new DocumentError('INVALID_REQUEST');
    (await this.destination(input));
  }
  async checkSave(input: SaveInput): Promise<void> {
    if (!Number.isSafeInteger(input.baseRevision) || input.baseRevision < 0) throw new DocumentError('INVALID_REQUEST');
    (await this.writable(input));
  }

  async rename(userId: string, documentId: string, title: string, baseTitle: string) {
    const next = title.trim();
    if (!next || next.length > 200 || /[\u0000-\u001f\u007f/\\]/.test(title)) {
      throw new DocumentError('INVALID_REQUEST');
    }
    return (await documentSaveTransaction(this.db, documentId, async () => {
      const current = (await this.getAvailable(userId, documentId));
      if (!current) throw new DocumentError('NOT_FOUND');
      if (!(await this.access.allows(userId, documentId, 'write')) ||
        (await this.db.prepare('SELECT 1 FROM dashboard_local_file WHERE ? IN (document_id,previous_document_id)').get(documentId))) {
        throw new DocumentError('ACCESS_DENIED');
      }
      if (current.title === next) return {id: documentId, title: next};
      if (current.title !== baseTitle) throw new DocumentError('CONFLICT');
      (await this.db.prepare('UPDATE documents SET title=? WHERE id=?').run(next, documentId));
      (await this.db.prepare("INSERT INTO events(kind,document_id,payload,created_at) VALUES('document.renamed',?,'{}',?)")
        .run(documentId, this.clock()));
      return {id: documentId, title: next};
    }));
  }
  private async effectiveMax():Promise<number> {return Math.min(this.maxBytes,((await this.db.prepare('SELECT document_limit_bytes FROM administration_state WHERE id=1').get()) as {document_limit_bytes:number}).document_limit_bytes);}
  private async prepared(blob: BlobRef): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(blob.digest) || !Number.isSafeInteger(blob.size) || blob.size < 0 || blob.size > (await this.effectiveMax())) throw new DocumentError('INVALID_REQUEST');
  }
  private async createFirstVersion(input: CreateInput, blob: BlobRef, id: string) {
    (await this.prepared(blob)); (await this.checkCreate(input)); input.signal?.throwIfAborted();
    const group = (await this.destination(input));
    (await this.db.prepare("INSERT INTO resources(id,kind,parent_id,owner_id,group_id) VALUES(?,'document',?,?,?)").run(id, input.parentId, input.userId, group));
    (await this.db.prepare('INSERT INTO documents(id,title,format,created_at) VALUES(?,?,?,?)').run(id, input.title.trim(), input.format, this.clock()));
    (await this.stageVersion(id, 1, input.userId, blob));
    (await this.db.prepare("INSERT INTO events(kind,document_id,payload,created_at) VALUES('document.accepted',?,'{}',?)").run(id,this.clock()));
  }
  /** The caller binds the Drive SHA-256 in this transaction. No background preview download. */
  async registerDriveGif(input: CreateInput, blob: BlobRef) {
    if(!this.db.inTransaction||this.store.backend!=='rclone'||input.format!=='gif'||!input.localOnly)throw new DocumentError('INVALID_REQUEST');
    const documentId=randomUUID();
    (await this.createFirstVersion(input,blob,documentId));
    return {documentId};
  }
  /** Internal commit API: caller must have durably stored/verified this BlobRef. */
  async commitPreparedCreate(input: CreateInput, blob: BlobRef, id: string = randomUUID()) {
    return (await transaction(this.db, async () => {
      (await this.createFirstVersion(input,blob,id));
      const jobId=(await this.stagePreview(id,1));
      if(!input.localOnly)(await queueGoogleStorageExport(this.db,id,input.userId));
      return { documentId: id, revision: 1, jobId, blob };
    }));
  }
  /** Internal commit API: caller must have durably stored/verified this BlobRef. */
  async commitPreparedSave(input: SaveInput, blob: BlobRef) {
    return (await documentSaveTransaction(this.db,input.documentId, async () => {
      (await this.prepared(blob)); (await this.checkSave(input)); input.signal?.throwIfAborted();
      const doc = (await this.writable(input)), revision = doc.local_revision + 1;
      (await this.stageVersion(doc.id, revision, input.userId, blob));
      const jobId = (await this.stagePreview(doc.id,revision));
      return { documentId: doc.id, revision, jobId, blob };
    }));
  }

  async create(input: CreateInput, source: AsyncIterable<Uint8Array>) {
    (await this.checkCreate(input));
    const id = randomUUID();
    return new DirectWriteIntents(this.db, this.store).write(
      { userId: input.userId, documentId: id, revision: 1 }, source,
      { maxBytes: await this.effectiveMax(), signal: input.signal },
      blob => this.commitPreparedCreate(input, blob, id),
    );
  }

  async save(input: SaveInput, source: AsyncIterable<Uint8Array>) {
    await this.checkSave(input);
    return new DirectWriteIntents(this.db, this.store).write(
      { userId: input.userId, documentId: input.documentId, revision: input.baseRevision + 1 }, source,
      { maxBytes: await this.effectiveMax(), signal: input.signal },
      blob => this.commitPreparedSave(input, blob),
    );
  }

  async getPublished(userId: string, documentId: string) {
    if (!(await this.access.allows(userId, documentId, 'read'))) return null;
    if(this.store.backend==='rclone'&&(await this.db.prepare('SELECT 1 FROM documents WHERE id=? AND published_revision<>local_revision').get(documentId)))return null;
    return (await this.db.prepare(`SELECT d.id,d.title,d.format,p.revision,p.manifest_digest AS "manifestDigest",p.converter_version AS "converterVersion",
      d.local_revision AS "localRevision",d.provider_revision AS "providerRevision"
      FROM documents d JOIN previews p ON p.document_id=d.id AND p.revision=d.published_revision WHERE d.id=?`).get(documentId)) as
      { id: string; title: string; format: string; revision: number; manifestDigest: string; converterVersion: string; localRevision: number; providerRevision: number | null } | undefined ?? null;
  }

  /** Metadata and editor access do not require a successful display conversion. */
  async getAvailable(userId:string,documentId:string){
    const published=(await this.getPublished(userId,documentId));if(published)return published;
    if(!(await this.access.allows(userId,documentId,'read')))return null;
    const row=(await this.db.prepare(`SELECT id,title,format,local_revision AS revision,local_revision AS "localRevision",
      provider_revision AS "providerRevision",published_revision FROM documents WHERE id=? AND local_revision>0`).get(documentId)) as {id:string;title:string;format:string;revision:number;localRevision:number;providerRevision:number|null;published_revision:number|null}|undefined;
    if(!row||!(await this.draftVisible(userId,documentId,row.published_revision)))return null;
    const status=(await this.processingStatus(userId,documentId));
    const {published_revision:_,...document}=row;
    return {...document,manifestDigest:null,converterVersion:null,previewState:status?.state??'queued',previewError:status?.errorCode??null};
  }

  async processingStatus(userId: string, documentId: string) {
    if (!(await this.access.allows(userId, documentId, 'read'))) return null;
    const row = (await this.db.prepare(`SELECT d.*,r.owner_id,u.admin_role FROM documents d JOIN resources r ON r.id=d.id
      JOIN users u ON u.id=? WHERE d.id=?`).get(userId, documentId)) as (Doc & { owner_id: string; admin_role: string }) | undefined;
    if (!row || !(await this.draftVisible(userId,documentId,row.published_revision))) return null;
    const job = (await this.db.prepare('SELECT state,error_code FROM jobs WHERE id=(SELECT preview_job_id FROM documents WHERE id=?)').get(documentId)) as { state: string; error_code: string | null } | undefined;
    const state = row.published_revision === row.local_revision && job?.state === 'succeeded' ? 'ready' : job?.state === 'failed' ? 'failed' : job?.state === 'running' ? 'preparing' : 'queued';
    return { documentId, localRevision: row.local_revision, publishedRevision: row.published_revision, state, errorCode: job?.error_code ?? null };
  }

  async publish(claim: ClaimedJob, value: PreviewManifest): Promise<'published' | 'superseded'> {
    const manifest = snapshotManifest(value);
    (await this.assertClaim(claim, manifest));
    const source = (await this.db.prepare('SELECT digest,size FROM document_versions WHERE document_id=? AND revision=?')
      .get(manifest.documentId, manifest.revision)) as BlobRef | undefined;
    const ref = await storeVerifiedManifest(this.store, source, manifest);
    return (await documentSaveTransaction(this.db, manifest.documentId, async () => {
      (await this.assertClaim(claim, manifest));
      const doc = (await this.db.prepare('SELECT d.local_revision,d.preview_job_id,r.trashed FROM documents d JOIN resources r ON r.id=d.id WHERE d.id=?').get(manifest.documentId)) as { local_revision: number; preview_job_id: string; trashed: number } | undefined;
      if (!doc || doc.trashed || doc.local_revision !== manifest.revision || doc.preview_job_id !== claim.id) {
        if (!(await this.queue.complete(claim, this.clock()))) throw new DocumentError('LEASE_LOST');
        return 'superseded';
      }
      (await this.db.prepare(repositorySql(this.db,'INSERT OR IGNORE INTO preview_manifests(manifest_digest,document_id,revision,converter_version,created_at) VALUES(?,?,?,?,?)',"INSERT INTO preview_manifests(manifest_digest,document_id,revision,converter_version,created_at) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING"))
        .run(ref.digest, manifest.documentId, manifest.revision, manifest.converterVersion, this.clock()));
      (await this.db.prepare(`INSERT INTO previews(document_id,revision,manifest_digest,converter_version,created_at) VALUES(?,?,?,?,?)
        ON CONFLICT(document_id,revision) DO UPDATE SET manifest_digest=excluded.manifest_digest,converter_version=excluded.converter_version,created_at=excluded.created_at`)
        .run(manifest.documentId, manifest.revision, ref.digest, manifest.converterVersion, this.clock()));
      (await this.db.prepare('UPDATE documents SET published_revision=? WHERE id=?').run(manifest.revision, manifest.documentId));
      (await this.db.prepare("INSERT INTO events(kind,document_id,payload,created_at) VALUES('preview.published',?,?,?)")
        .run(manifest.documentId, JSON.stringify({ documentId: manifest.documentId, revision: manifest.revision, manifestDigest: ref.digest, converterVersion: manifest.converterVersion }), this.clock()));
      if (!(await this.queue.complete(claim, this.clock()))) throw new DocumentError('LEASE_LOST');
      return 'published';
    }));
  }

  private async assertClaim(claim: ClaimedJob, manifest: PreviewManifest): Promise<void> {
    if (!(await this.queue.owns(claim, this.clock()))) throw new DocumentError('LEASE_LOST');
    const job = (await this.queue.status(claim.id))!;
    if (job.kind !== 'preview.prepare' || job.payload.documentId !== manifest.documentId || job.payload.revision !== manifest.revision || job.payload.converterVersion !== manifest.converterVersion) throw new DocumentError('INVALID_PREVIEW');
  }
}
