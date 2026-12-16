/** Maximum age of an online identity check used to authorize a request. */
export const identityFreshnessMs = 30_000;

export function identityCheckIsFresh(checkedAt: number, now = Date.now()): boolean {
  const age = now - checkedAt;
  return age >= 0 && age < identityFreshnessMs;
}

export class IdentityStatusUnavailable extends Error {
  constructor() {
    super('Current identity status is unavailable');
  }
}

/** Current directory state, using the existing confidential YourSpace product client. */
export async function yourSpaceSubjectStatus(
  fetchStatus: (url: string, init: RequestInit) => Promise<Response>,
  origin: string,
  clientId: string,
  clientSecret: string,
  subject: string,
): Promise<{active: boolean; role?: string}> {
  const checkedAt = Date.now();
  try {
    const response = await fetchStatus(`${origin}/api/directory/people/${encodeURIComponent(subject)}`, {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: {authorization: 'Basic ' + btoa(encodeURIComponent(clientId) + ':' + encodeURIComponent(clientSecret)), 'cache-control': 'no-cache'},
    });
    if (!identityCheckIsFresh(checkedAt)) throw new IdentityStatusUnavailable();
    if (response.status === 404) return {active: false};
    if (!response.ok) throw new IdentityStatusUnavailable();
    const profile = await response.json();
    if (!identityCheckIsFresh(checkedAt) || profile?.id !== subject || typeof profile.active !== 'boolean' ||
        typeof profile.erased !== 'boolean' || typeof profile.membershipStatus !== 'string' || typeof profile.role !== 'string')
      throw new IdentityStatusUnavailable();
    return {active: profile.active && !profile.erased && profile.membershipStatus !== 'left', role: profile.role};
  } catch {
    throw new IdentityStatusUnavailable();
  }
}

/** Share a check in flight and reuse a definitive result only within its freshness window. */
export class IdentityChecks<T> {
  private readonly confirmed = new Map<string, {value: T; startedAt: number}>();
  private readonly pending = new Map<string, Promise<T>>();

  remember(key: string, value: T, startedAt = Date.now()): void {
    if (!identityCheckIsFresh(startedAt)) return;
    if (!this.confirmed.has(key) && this.confirmed.size >= 4096)
      this.confirmed.delete(this.confirmed.keys().next().value!);
    this.confirmed.set(key, {value, startedAt});
  }

  private readonly refreshAfterMs: number;

  constructor(refreshAfterMs = identityFreshnessMs) {
    this.refreshAfterMs = refreshAfterMs;
  }

  async check(key: string, prove: () => Promise<T>): Promise<T> {
    const confirmed = this.confirmed.get(key);
    if (confirmed && identityCheckIsFresh(confirmed.startedAt) && Date.now() - confirmed.startedAt < this.refreshAfterMs)
      return confirmed.value;
    const pending = this.pending.get(key);
    if (pending) return pending;
    const startedAt = Date.now();
    const task = (async () => {
      let value: T;
      try {
        value = await prove();
        if (!identityCheckIsFresh(startedAt)) throw new IdentityStatusUnavailable();
      } catch (error) {
        const last = this.confirmed.get(key);
        if (last && identityCheckIsFresh(last.startedAt)) return last.value;
        throw error;
      }
      const observed = this.confirmed.get(key);
      if (observed && observed !== confirmed && identityCheckIsFresh(observed.startedAt)) return observed.value;
      this.remember(key, value, startedAt);
      return value;
    })();
    this.pending.set(key, task);
    try { return await task; }
    finally { this.pending.delete(key); }
  }
}

export function oidcStatusUrl(value: string | undefined): string | undefined {
  if (!value) return;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new TypeError('OIDC status endpoint must be an HTTPS URL without embedded credentials, query, or fragment');
  return url.href;
}

/** A confidential provider adapter can check the subject directly, without a browser session. */
export async function externalSubjectStatus(
  fetchStatus: (url: string, init: RequestInit) => Promise<Response>,
  url: string,
  clientId: string,
  clientSecret: string,
  subject: string,
): Promise<{active: boolean; admin: boolean}> {
  const checkedAt = Date.now();
  try {
    const response = await fetchStatus(url, {
      method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: {authorization: 'Basic ' + btoa(encodeURIComponent(clientId) + ':' + encodeURIComponent(clientSecret)), 'cache-control': 'no-cache'},
      body: new URLSearchParams({sub: subject}),
    });
    if (!response.ok) throw new IdentityStatusUnavailable();
    const data = await response.json();
    if (!identityCheckIsFresh(checkedAt) || data?.sub !== subject || typeof data.active !== 'boolean' || typeof data.admin !== 'boolean')
      throw new IdentityStatusUnavailable();
    return {active: data.active, admin: data.admin};
  } catch {
    throw new IdentityStatusUnavailable();
  }
}
