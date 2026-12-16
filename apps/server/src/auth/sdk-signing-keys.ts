// Canonical SDK source. Product copies are written by sync-signing-keys.mjs.
/** Resolve one signing key. An unknown key ID can trigger one read from the configured issuer. */
export async function withSigningKeyRefresh<K>(
  kid: string | undefined,
  load: (fresh: boolean) => Promise<K[]>,
  matches: (key: K) => boolean,
): Promise<K | undefined> {
  const available = (await load(false)).filter(matches);
  if (available.length === 1) return available[0];
  if (available.length || !kid) return undefined;
  const refreshed = (await load(true)).filter(matches);
  return refreshed.length === 1 ? refreshed[0] : undefined;
}
