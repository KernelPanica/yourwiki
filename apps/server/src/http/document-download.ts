import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { BlobStore } from '../storage/blobs.ts';
import { errorEnvelope } from '../errors.ts';
import { byteRange } from './byte-range.ts';

type Source = {digest: string; size: number; format: string} | 'denied' | null;
type Awaitable<T> = T | Promise<T>;

export function registerDocumentDownload(app: FastifyInstance, store: BlobStore,
  authenticate: (request: FastifyRequest) => Awaitable<{userId: string} | null>,
  publishedSource: (userId: string, documentId: string) => Awaitable<Source>) {
  const params = {type:'object', required:['id'], properties:{id:{type:'string',minLength:1,maxLength:128}}};
  app.get<{Params:{id:string}}>('/api/documents/:id/content', {schema:{params}}, async (request, reply) => {
    const actor = await authenticate(request);
    if (!actor) return reply.code(401).send(errorEnvelope('SESSION_REQUIRED', request.id));
    const source = await publishedSource(actor.userId, request.params.id);
    if (!source) return reply.code(404).send(errorEnvelope('NOT_FOUND', request.id));
    if (source === 'denied') return reply.code(403).send(errorEnvelope('ACCESS_DENIED', request.id));
    const range = byteRange(request.headers.range, source.size);
    reply.header('accept-ranges', 'bytes');
    if (range === null) return reply.code(416).header('content-range', `bytes */${source.size}`).send(errorEnvelope('INVALID_RANGE', request.id));
    reply.type('application/octet-stream').header('content-disposition', `attachment; filename="document.${source.format}"`);
    reply.header('content-length', range ? range.end - range.start + 1 : source.size);
    if (range) reply.code(206).header('content-range', `bytes ${range.start}-${range.end}/${source.size}`);
    return reply.send(await store.read(source.digest, range));
  });

}
