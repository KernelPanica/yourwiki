import type {BlobRef, BlobStore} from './storage/blobs.ts';
import {DocumentError} from './document-errors.ts';

export interface PreviewArtifact extends BlobRef { name: string; mimeType: string }
export interface PreviewManifest {
  schemaVersion: 1; documentId: string; revision: number; sourceDigest: string;
  converterVersion: string; kind: 'document' | 'table' | 'presentation' | 'pdf' | 'canvas' | 'drawio' | 'file';
  primary: string; artifacts: PreviewArtifact[];
}
export function snapshotManifest(value: PreviewManifest): PreviewManifest {
  // Snapshot the manifest before async verification; caller mutation cannot
  // swap the references that were verified for different published references.
  let manifest: PreviewManifest;
  try {
    const encoded = JSON.stringify(value);
    if (Buffer.byteLength(encoded) > 1024 * 1024) throw new Error();
    manifest = JSON.parse(encoded);
  } catch { throw new DocumentError('INVALID_PREVIEW'); }
  validateManifest(manifest);
  return manifest;
}

export async function storeVerifiedManifest(store: BlobStore, source: BlobRef | undefined, manifest: PreviewManifest) {
  if (!source || source.digest !== manifest.sourceDigest || !await store.verify(source)) throw new DocumentError('INVALID_PREVIEW');
  for (const asset of manifest.artifacts) if (!await store.verify(asset)) throw new DocumentError('INVALID_PREVIEW');
  const encoded = Buffer.from(JSON.stringify(manifest));
  return (await store.put((async function* () { yield encoded; })(), { maxBytes: 1024 * 1024 }));
}

function validateManifest(value: PreviewManifest): void {
  if (!value || value.schemaVersion !== 1 || typeof value.documentId !== 'string' || !Number.isSafeInteger(value.revision) || value.revision < 1
    || !/^[a-f0-9]{64}$/.test(value.sourceDigest) || typeof value.converterVersion !== 'string' || !value.converterVersion || value.converterVersion.length > 128
    || !['document','table','presentation','pdf','canvas','drawio','file'].includes(value.kind) || !Array.isArray(value.artifacts) || !value.artifacts.length || value.artifacts.length > 10000) throw new DocumentError('INVALID_PREVIEW');
  const names = new Set<string>();
  for (const asset of value.artifacts) {
    if (!asset || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(asset.name) || names.has(asset.name) || !/^[a-f0-9]{64}$/.test(asset.digest)
      || !Number.isSafeInteger(asset.size) || asset.size < 0 || typeof asset.mimeType !== 'string' || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(asset.mimeType)) throw new DocumentError('INVALID_PREVIEW');
    names.add(asset.name);
  }
  if (!names.has(value.primary)) throw new DocumentError('INVALID_PREVIEW');
}
