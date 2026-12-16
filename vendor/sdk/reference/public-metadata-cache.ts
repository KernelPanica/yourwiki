// Build-fixed selection: Redis builds import /redis-compatible and set provider: 'redis'.
import { createCache } from '@yourworkspace/cache/integrated';
import { createPublicCache } from '@yourworkspace/cache/public-cache';
import type { Cache } from '@yourworkspace/cache/integrated';

export function publicMetadataCache(env: Record<string, string | undefined>) {
  return createPublicCache({ namespace: 'example:public-products', provider: 'integrated', createCache, env });
}

// Call only after product access checks; never cache private/session data here.
export async function readPublicMetadata<T>(cache: Cache, key: string, load: () => Promise<T>): Promise<T> {
  try {
    const hit = await cache.get(key);
    if (hit !== null) return JSON.parse(hit) as T;
  } catch { /* An unavailable cache or malformed cached JSON falls through to origin. */ }
  const value = await load();
  try { await cache.set(key, JSON.stringify(value), 30); } catch { /* Origin reads stay available. */ }
  return value;
}

// The application owns invalidation after origin writes and calls cache.close()
// during shutdown. Redis deployments install @redis/client separately.
