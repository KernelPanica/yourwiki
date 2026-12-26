/** Keep metadata request targets below common 8 KiB request-line limits. */
export function metadataBatches(ids: readonly string[]): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  for (const id of new Set(ids)) {
    if (
      batch.length &&
      (batch.length >= 100 ||
        encodeURIComponent(JSON.stringify([...batch, id])).length > 6000)
    ) {
      batches.push(batch);
      batch = [];
    }
    batch.push(id);
  }
  if (batch.length) batches.push(batch);
  return batches;
}
