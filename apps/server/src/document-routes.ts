import {documentSourceAdmissionSql} from './document-visibility.ts';
import {derivedViewer} from './derived-viewer.ts';
import type {DocumentOperationTimeline} from './providers/provider-operation-routes.ts';
import {registerDocumentDownload} from './http/document-download.ts';
import {documentBreadcrumbs} from './resource-breadcrumbs.ts';
import {GoogleActivity} from './providers/google-activity.ts';
import {GoogleOriginals} from './providers/google-grant-sync.ts';
import {SyncActions} from './providers/sync-actions.ts';
import {ProviderSync} from './providers/sync-status.ts';
import {SourceDelivery} from './providers/delivery-status.ts';
import {officeFormats} from './office/formats.ts';
import {RecentDocuments} from './recent.ts';
import {byteRange} from './http/byte-range.ts';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import type { Database } from './database.ts';
import { PdfLayerService } from './pdf-layers.ts';
import { AccessService } from './access.ts';
import { DocumentService, DocumentError } from './documents.ts';
import type { PreviewManifest } from './documents.ts';
import { BlobStore, BlobTooLargeError } from './storage/blobs.ts';
import { sessionCookie } from './auth/routes.ts';
import { authenticateSession, validCsrf } from './auth/sessions.ts';
import { errorEnvelope } from './errors.ts';

const previewCsp = "sandbox allow-same-origin; default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const idSchema = { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 128 } } };


export function registerDocuments(app: FastifyInstance, db: Database, store: BlobStore, publicUrl: string, maxBytes = 4 * 1024 ** 3, officeConfigured = false, googleTrashConfigured = false, googleAccessConfigured = false,operationTimeline?:DocumentOperationTimeline): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Invalid file size limit');
  const service = new DocumentService(db, store, { maxBytes });
  db.function('yourwiki_title_matches',{deterministic:true},(title:unknown,query:unknown)=>typeof title==='string'&&typeof query==='string'&&title.normalize('NFKC').toLocaleLowerCase().includes(query.normalize('NFKC').toLocaleLowerCase())?1:0);
  const recent = new RecentDocuments(db, service);
  const sourceDelivery = new SourceDelivery(db,store);
  const sourceSync = new ProviderSync(db,store);
  const googleActivity = new GoogleActivity(db);
  const sourceSyncActions = new SyncActions(db,store);
  const access = new AccessService(db);
  const originals=googleAccessConfigured?new GoogleOriginals(db):null;
  const pdfLayers = new PdfLayerService(db, store, { maxBytes });
  const origin = new URL(publicUrl).origin;
  async function identity(request: FastifyRequest, reply: FastifyReply, mutation = false) {
    const session = (await authenticateSession(db, sessionCookie(request)));
    if (!session) { reply.code(401).send(errorEnvelope('SESSION_REQUIRED', request.id)); return null; }
    if (mutation && (request.headers.origin !== origin || typeof request.headers['x-csrf-token'] !== 'string' || !validCsrf(session, request.headers['x-csrf-token']))) {
      reply.code(403).send(errorEnvelope('CSRF_REJECTED', request.id)); return null;
    }
    return session;
  }
  const notFound = (request: FastifyRequest, reply: FastifyReply) => reply.code(404).send(errorEnvelope('NOT_FOUND', request.id));
  const fail = (error: unknown, request: FastifyRequest, reply: FastifyReply) => {
    if (error instanceof BlobTooLargeError) return reply.code(413).send(errorEnvelope('PAYLOAD_TOO_LARGE', request.id));
    if (!(error instanceof DocumentError)) throw error;
    const status = ({ NOT_FOUND: 404, ACCESS_DENIED: 403, CONFLICT: 409, OFFICE_ACTIVE: 409, HISTORY_LIMIT: 409, INVALID_REQUEST: 400 } as Record<string, number>)[error.code] ?? 500;
    const body = errorEnvelope(status === 500 ? 'INTERNAL_ERROR' : error.code, request.id);
    body.operationId = error.recoveryId;
    if (error.code === 'CONFLICT') body.recoveryActions = ['copy_changes', 'download_changes', 'reload'];
    if (error.code === 'HISTORY_LIMIT') body.recoveryActions = ['download_changes', 'download_history', 'disable_history'];
    if (error.code === 'OFFICE_ACTIVE') body.recoveryActions = ['open_office', 'copy_changes', 'download_changes'];
    return reply.code(status).send(body);
  };

  async function visible(userId: string, id: string) {
    const document = (await service.getAvailable(userId, id));
    const storagePending=!!(await db.prepare("SELECT 1 FROM google_storage_exports WHERE document_id=? AND state!='confirmed'").get(id));
    return document ? { ...document,breadcrumbs:(await documentBreadcrumbs(db,userId,id,access)),...(storagePending?{storagePending:true}:{}), capabilities: { office: !storagePending && officeConfigured && officeFormats.has(document.format) && (await access.allowsSourceDelivery(userId,id)), ...(googleTrashConfigured&&(await db.prepare("SELECT 1 FROM users u,provider_source_bindings b JOIN provider_connections c ON c.id=b.connection_id WHERE u.id=? AND u.active=1 AND u.admin_role IN ('giga','simple') AND b.document_id=? AND c.provider='google' AND c.enabled=1").get(userId,id))?{googleTrash:true}:{}),write: !storagePending && (await access.allows(userId, id, 'write')), export: (await access.allowsSourceDelivery(userId, id)) } } : null;
  }
  app.get<{Querystring:{after?:string;limit?:string}}>('/api/recent', async (request,reply)=>{
    const actor=(await identity(request,reply));if(!actor)return;
    const query=request.query;
    if(Object.keys(query).some(key=>!['after','limit'].includes(key))||query.after!==undefined&&typeof query.after!=='string'||query.limit!==undefined&&(typeof query.limit!=='string'||!/^[1-9][0-9]{0,2}$/.test(query.limit)))return reply.code(400).send(errorEnvelope('INVALID_REQUEST',request.id));
    try{const page=(await recent.list(actor.userId,{after:query.after,limit:query.limit===undefined?undefined:Number(query.limit)}));return {...page,items:(await (async()=>{const out=[];for(const value of page.items)out.push(await (async document=>({...document,capabilities:{office:officeConfigured&&officeFormats.has(document.format)&&(await access.allowsSourceDelivery(actor.userId,document.id)),write:(await access.allows(actor.userId,document.id,'write')),export:(await access.allowsSourceDelivery(actor.userId,document.id))}}))(value));return out;})())};}catch(error){return fail(error,request,reply);}
  });
  app.post<{Params:{id:string}}>('/api/documents/:id/visit',{schema:{params:idSchema}},async (request,reply)=>{
    const actor=(await identity(request,reply,true));if(!actor)return;
    try{(await recent.record(actor.userId,request.params.id));return reply.code(204).send();}catch(error){return fail(error,request,reply);}
  });
  // Navigation needs only these safe fields, not source delivery or editor capabilities.
  app.get<{ Querystring: { ids: string } }>(
    "/api/document-metadata",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["ids"],
          properties: { ids: { type: "string", maxLength: 6000 } },
        },
      },
    },
    async (request, reply) => {
      const actor = await identity(request, reply);
      if (!actor) return;
      let ids: string[];
      try {
        const value: unknown = JSON.parse(request.query.ids);
        if (
          encodeURIComponent(request.query.ids).length > 6000 ||
          !Array.isArray(value) ||
          value.length > 100 ||
          value.some(
            (id) => typeof id !== "string" || !id.length || id.length > 128,
          )
        ) {
          return reply
            .code(400)
            .send(errorEnvelope("INVALID_REQUEST", request.id));
        }
        ids = [...new Set(value)];
      } catch {
        return reply.code(400).send(errorEnvelope("INVALID_REQUEST", request.id));
      }
      if (!ids.length) return { items: [] };
      const rows = (await db
        .prepare(
          `SELECT d.id,d.title,d.format FROM documents d
        JOIN resources r ON r.id=d.id JOIN users u ON u.id=? AND u.active=1
        WHERE d.id IN (${ids.map(() => "?").join(",")}) AND d.local_revision>0 AND r.trashed=0
        AND NOT EXISTS(SELECT 1 FROM resource_tombstones t WHERE t.resource_id=d.id)
        AND NOT EXISTS(SELECT 1 FROM dashboard_local_file x WHERE d.id=x.document_id OR d.id=x.previous_document_id)
        AND (d.published_revision IS NOT NULL OR (${documentSourceAdmissionSql}))
      `,
        )
        .all(actor.userId, ...ids)) as {
        id: string;
        title: string;
        format: string;
      }[];
      const visible = new Map<
        string,
        { id: string; title: string; format: string }
      >();
      for (const row of rows) {
        if (await access.allows(actor.userId, row.id, "read"))
          visible.set(row.id, row);
      }
      return {
        items: ids.flatMap((id) => (visible.has(id) ? [visible.get(id)!] : [])),
      };
    },
  );

  app.get<{ Querystring: { after?: string; limit?: number; q?:string } }>('/api/documents', { schema: { querystring: {
    type: 'object', additionalProperties: false, properties: { q:{type:'string',maxLength:200}, after: { type: 'string', maxLength: 128 }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
  } } }, async (request, reply) => {
    const actor = (await identity(request, reply)); if (!actor) return;
    const candidates=(await db.prepare(`SELECT d.id FROM documents d JOIN resources r ON r.id=d.id WHERE d.local_revision>0 AND r.trashed=0 AND NOT EXISTS(SELECT 1 FROM resource_tombstones t WHERE t.resource_id=d.id) AND NOT EXISTS(SELECT 1 FROM dashboard_local_file x WHERE d.id=x.document_id OR d.id=x.previous_document_id) AND d.id>? AND yourwiki_title_matches(d.title,?) ORDER BY d.id`).iterate(request.query.after??'',request.query.q?.trim()??'')) as Iterable<{id:string}>;
    const items=[];let nextCursor:string|null=null;
    for(const row of candidates){const document=(await visible(actor.userId,row.id));if(!document)continue;if(items.length>=(request.query.limit??50)){nextCursor=items.at(-1)!.id;break;}items.push(document);}
    return {items,nextCursor};
  });

  app.get<{ Params: { id: string } }>('/api/documents/:id', { schema: { params: idSchema } }, async (request, reply) => {
    const actor = (await identity(request, reply)); if (!actor) return;
    return (await visible(actor.userId, request.params.id)) ?? notFound(request, reply);
  });
  app.patch<{ Params: { id: string }; Body: {title?: unknown; baseTitle?: unknown} | null }>('/api/documents/:id', {
    bodyLimit: 32768,
    schema: {params: idSchema},
  }, async (request, reply) => {
    const actor = (await identity(request, reply, true));
    if (!actor) return;
    try {
      const {title, baseTitle} = request.body ?? {};
      if (typeof title !== 'string' || typeof baseTitle !== 'string' || baseTitle.length > 4096) {
        throw new DocumentError('INVALID_REQUEST');
      }
      return (await service.rename(actor.userId, request.params.id, title, baseTitle));
    } catch (error) {
      if (error instanceof DocumentError && error.code === 'CONFLICT') {
        return reply.code(409).send(errorEnvelope('CONFLICT', request.id));
      }
      return fail(error, request, reply);
    }
  });
  app.get<{ Params: { id: string } }>('/api/documents/:id/processing', { schema: { params: idSchema } }, async (request, reply) => {
    const actor = (await identity(request, reply)); if (!actor) return;
    return (await service.processingStatus(actor.userId, request.params.id)) ?? notFound(request, reply);
  });

  // A manifest receipt, not a caller-supplied digest, authorizes asset lookup.
  async function manifest(request: FastifyRequest, reply: FastifyReply, id: string, digest: string) {
    const actor = (await identity(request, reply)); if (!actor) return null;
    const source=/^[a-f0-9]{64}$/.test(digest)&&(await service.getPublished(actor.userId,id))
      ? (await db.prepare('SELECT v.digest,v.size FROM preview_manifests p JOIN document_versions v ON v.document_id=p.document_id AND v.revision=p.revision WHERE p.document_id=? AND p.manifest_digest=?').get(id,digest)) as {digest:string;size:number}|undefined
      : undefined;
    if (!source) {
      notFound(request, reply); return null;
    }
    const info = await store.stat(digest);
    if (info.size > 1024 * 1024) throw new Error('Invalid stored manifest size');
    const value=JSON.parse((await buffer(await store.read(digest))).toString()) as PreviewManifest;
    return {actor,source,value};
  }
  app.get<{ Params: { id: string } }>('/api/documents/:id/view', { schema: { params: idSchema } }, async (request, reply) => {
    try{const actor = (await identity(request, reply)); if (!actor) return;
    const document = (await visible(actor.userId, request.params.id));
    if (!document) return notFound(request, reply);
    const timelineCursor=await operationTimeline?.baseline(document.id);
    const timelineSeed=()=>operationTimeline&&timelineCursor!==undefined?{operationTimeline:operationTimeline.seed(actor,document.id,timelineCursor)}:{};
    if(!document.manifestDigest)return {...timelineSeed(),document,manifest:{kind:'pending',primary:'',artifacts:[]},presentation:null,
      googleActivity:(await googleActivity.status(actor.userId,document.id)),...(originals?{googleOriginal:(await originals.describe(actor.userId,document.id))}:{}),
      sourceDelivery:(await sourceDelivery.status(actor.userId,document.id)),sourceSync:(await sourceSync.status(actor.userId,document.id)),sourceSyncAction:(await sourceSyncActions.active(actor.userId,document.id))};
    const receipt = await manifest(request, reply, document.id, document.manifestDigest);
    if (!receipt) return;
    const value=derivedViewer(receipt.value,receipt.source.digest,(await access.allowsSourceDelivery(actor.userId,document.id)));
    let presentation = null;
    if (value.kind === 'presentation') {
      const primary = value.artifacts.find(item => item.name === value.primary);
      if (!primary || primary.mimeType !== 'application/json' || primary.size > 1024 * 1024) throw new Error('Invalid presentation index');
      presentation = JSON.parse((await buffer(await store.read(primary.digest))).toString());
    }
    if(!(await identity(request,reply)))return;
    return {...timelineSeed(), googleActivity:(await googleActivity.status(actor.userId,document.id)),...(originals?{googleOriginal:(await originals.describe(actor.userId,document.id))}:{}),document, manifest: value, presentation,sourceDelivery:(await sourceDelivery.status(actor.userId,document.id)),sourceSync:(await sourceSync.status(actor.userId,document.id)),sourceSyncAction:(await sourceSyncActions.active(actor.userId,document.id)) };}catch(error){return fail(error,request,reply);}
  });
  app.get<{ Params: { id: string; digest: string } }>('/api/documents/:id/previews/:digest', async (request, reply) => {
    const receipt = await manifest(request, reply, request.params.id, request.params.digest);
    if (!receipt) return;
    return receipt.value;
  });
  app.get<{ Params: { id: string; digest: string; name: string } }>('/api/documents/:id/previews/:digest/assets/:name', async (request, reply) => {
    const receipt = await manifest(request, reply, request.params.id, request.params.digest);
    if (!receipt) return;
    const value=receipt.value;
    const asset = value.artifacts.find(item => item.name === request.params.name);
    if (!asset) return notFound(request, reply);
    if(asset.digest===receipt.source.digest&&!(await access.allowsSourceDelivery(receipt.actor.userId,request.params.id)))
      return reply.code(403).send(errorEnvelope('ACCESS_DENIED',request.id));
    reply.header('content-security-policy', previewCsp);
    reply.header('cross-origin-resource-policy', 'same-origin');
    const range = byteRange(request.headers.range, asset.size);
    reply.header('accept-ranges', 'bytes');
    if (range === null) return reply.code(416).header('content-range', `bytes */${asset.size}`).send(errorEnvelope('INVALID_RANGE', request.id));
    reply.type(asset.mimeType).header('content-length', range ? range.end - range.start + 1 : asset.size);
    if (range) reply.code(206).header('content-range', `bytes ${range.start}-${range.end}/${asset.size}`);
    const source=await store.read(asset.digest,range);
    let nextCheck=0;
    const allowed=async (force=false)=>{const now=Date.now();if(!force&&now<nextCheck)return true;const current=(await authenticateSession(db,sessionCookie(request)));const ok=current?.userId===receipt.actor.userId&&!!(await service.getPublished(current.userId,request.params.id))&&(asset.digest!==receipt.source.digest||(await access.allowsSourceDelivery(current.userId,request.params.id)));if(ok)nextCheck=now+1000;return ok;};
    if(!(await allowed(true))){source.destroy();return reply.code(403).type('application/json').removeHeader('content-length').send(errorEnvelope('ACCESS_DENIED',request.id));}
    return reply.send(Readable.from((await (async function*(){try{let first=true;for await(const chunk of source){if(!(await allowed(first)))throw new DocumentError('ACCESS_DENIED');first=false;yield chunk;}}finally{source.destroy();}})())));
  });
  registerDocumentDownload(app,store,async request=>(await authenticateSession(db,sessionCookie(request))),async (userId,id)=>{
    const published=(await service.getPublished(userId,id));
    if (!published) return null;
    if (!(await access.allowsSourceDelivery(userId,id))) return 'denied';
    const source=(await db.prepare('SELECT digest,size FROM document_versions WHERE document_id=? AND revision=?')
      .get(id,published.revision)) as {digest:string;size:number};
    return {...source,format:published.format};
  });

  // Layer revisions and recovery IDs authorize lookup; raw blob digests never do.
  app.get<{ Params: { id: string } }>('/api/documents/:id/pdf', { schema: { params: idSchema } }, async (request, reply) => {
    const actor = (await identity(request, reply)); if (!actor) return;
    return (await pdfLayers.state(actor.userId, request.params.id)) ?? notFound(request, reply);
  });
  async function pdfBytes(request: FastifyRequest, reply: FastifyReply, recovery: boolean) {
    const actor = (await identity(request, reply)); if (!actor) return;
    const params = request.params as { id: string; revision?: number; recoveryId?: string };
    if (!(await pdfLayers.state(actor.userId, params.id))) return notFound(request, reply);
    const blob = (recovery
      ? (await db.prepare('SELECT digest,size FROM recovery_copies WHERE id=? AND document_id=? AND author_id=?').get(params.recoveryId, params.id, actor.userId))
      : (await db.prepare('SELECT digest,size FROM pdf_layer_versions WHERE document_id=? AND revision=?').get(params.id, params.revision))) as { digest: string; size: number } | undefined;
    if (!blob) return notFound(request, reply);
    if (!(await access.allowsSourceDelivery(actor.userId, params.id))) return reply.code(403).send(errorEnvelope('ACCESS_DENIED', request.id));
    const range = byteRange(request.headers.range, blob.size);
    reply.header('accept-ranges', 'bytes').header('cross-origin-resource-policy', 'same-origin');
    reply.header('content-security-policy', previewCsp);
    if (range === null) return reply.code(416).header('content-range', `bytes */${blob.size}`).send(errorEnvelope('INVALID_RANGE', request.id));
    reply.type('application/pdf').header('content-length', range ? range.end - range.start + 1 : blob.size);
    if (recovery) reply.header('content-disposition', 'attachment; filename="recovered.pdf"');
    if (range) reply.code(206).header('content-range', `bytes ${range.start}-${range.end}/${blob.size}`);
    const source=await store.read(blob.digest,range);
    let nextCheck=0;
    const allowed=async (force=false)=>{const now=Date.now();if(!force&&now<nextCheck)return true;const current=(await authenticateSession(db,sessionCookie(request)));const ok=current?.userId===actor.userId&&(await access.allowsSourceDelivery(current.userId,params.id));if(ok)nextCheck=now+1000;return ok;};
    if(!(await allowed(true))){source.destroy();return reply.code(403).type('application/json').removeHeader('content-length').send(errorEnvelope('ACCESS_DENIED',request.id));}
    return reply.send(Readable.from((await (async function*(){try{let first=true;for await(const chunk of source){if(!(await allowed(first)))throw new DocumentError('ACCESS_DENIED');first=false;yield chunk;}}finally{source.destroy();}})())));
  }
  app.get('/api/documents/:id/pdf/layers/:revision', { schema: { params: {
    type: 'object', required: ['id','revision'], properties: { id: { type: 'string', minLength: 1, maxLength: 128 }, revision: { type: 'integer', minimum: 1 } },
  } } }, async (request, reply) => (await pdfBytes(request, reply, false)));
  app.get('/api/documents/:id/pdf/recovery/:recoveryId', { schema: { params: {
    type: 'object', required: ['id','recoveryId'], properties: { id: { type: 'string', minLength: 1, maxLength: 128 }, recoveryId: { type: 'string', format: 'uuid' } },
  } } }, async (request, reply) => (await pdfBytes(request, reply, true)));

  // Encapsulation limits the unbuffered parser to file mutation routes.
  app.register(async upload => {
    upload.addContentTypeParser('application/octet-stream', (_request, payload, done) => done(null, payload));
    upload.addHook('onRequest', async (request, reply) => { (await identity(request, reply, true)); });
    const query = { type: 'object', additionalProperties: false, required: ['title', 'format'], properties: {
      title: { type: 'string', minLength: 1, maxLength: 200 }, format: { type: 'string', pattern: '^[a-z0-9][a-z0-9.-]{0,31}$' },
      parentId: { type: 'string', minLength: 1, maxLength: 128 }, groupId: { type: 'string', minLength: 1, maxLength: 128 },
    } };
    async function receive(request: FastifyRequest, reply: FastifyReply, save: boolean) {
      const actor = (await identity(request, reply, true)); if (!actor) return;
      if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/octet-stream') return reply.code(415).send(errorEnvelope('UNSUPPORTED_MEDIA_TYPE', request.id));
      const controller = new AbortController();
      const abort = () => controller.abort();
      request.raw.once('aborted', abort);
      try {
        const q = request.query as { title: string; format: string; parentId?: string; groupId?: string; baseRevision?: number };
        const source = request.body as Readable;
        const result = save
          ? await service.save({ userId: actor.userId, documentId: (request.params as { id: string }).id, baseRevision: q.baseRevision!, signal: controller.signal }, source)
          : await service.create({ userId: actor.userId, title: q.title, format: q.format, parentId: q.parentId ?? null, groupId: q.groupId, signal: controller.signal }, source);
        return reply.code(save ? 202 : 201).send({ documentId: result.documentId, revision: result.revision, jobId: result.jobId, state: 'queued' });
      } catch (error) { return fail(error, request, reply); }
      finally { request.raw.removeListener('aborted', abort); }
    }
    upload.put<{ Params: { id: string }; Querystring: { baseRevision: number; layerRevision: number; replaceStaleLayer?: boolean } }>('/api/documents/:id/pdf/layer', { schema: { params: idSchema, querystring: {
      type: 'object', additionalProperties: false, required: ['baseRevision','layerRevision'], properties: {
        baseRevision: { type: 'integer', minimum: 1 }, layerRevision: { type: 'integer', minimum: 0 }, replaceStaleLayer: { type: 'boolean', default: false },
      },
    } } }, async (request, reply) => {
      const actor = (await identity(request, reply, true)); if (!actor) return;
      if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/octet-stream') return reply.code(415).send(errorEnvelope('UNSUPPORTED_MEDIA_TYPE', request.id));
      const controller = new AbortController(), abort = () => controller.abort();
      request.raw.once('aborted', abort);
      try {
        const saved = await pdfLayers.save({ userId: actor.userId, documentId: request.params.id, ...request.query, signal: controller.signal }, request.body as Readable);
        return { baseRevision: saved.baseRevision, layerRevision: saved.layerRevision, state: 'saved' };
      } catch (error) { return fail(error, request, reply); }
      finally { request.raw.removeListener('aborted', abort); }
    });
    upload.post('/api/documents', { schema: { querystring: query } }, async (request, reply) => (await receive(request, reply, false)));
    upload.put('/api/documents/:id/content', { schema: { params: idSchema, querystring: {
      type: 'object', additionalProperties: false, required: ['baseRevision'], properties: { baseRevision: { type: 'integer', minimum: 0 } },
    } } }, async (request, reply) => (await receive(request, reply, true)));
  });
}
