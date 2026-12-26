import {legacySessionLifetimeMs,spaceSessionDeadline} from '@yourworkspace/service/session-deadline';
export {legacySessionLifetimeMs as DEFAULT_SESSION_LIFETIME};

/** Standalone OIDC only. Never read or validate the retired site settings for YourSpace. */
export function externalSessionMaxHours(value: string | undefined): number {
  const hours=value===undefined ? legacySessionLifetimeMs/3600000 : Number(value);
  if (!Number.isSafeInteger(hours) || hours<1 || hours>720) {
    throw new Error('YOURWIKI_SESSION_MAX_HOURS must be an integer from 1 to 720');
  }
  return hours;
}

/** Space sets the deadline at sign-in. A refresh never starts a new browser session. */
export function loginSessionLifetime(identity: {
  refreshToken?: string;
  expiresAt: number;
  authenticatedAt?: number;
  sessionExpiresAt?: number;
}, now: number, externalHours?: number): number {
  if (externalHours!==undefined) {
    const deadline=Math.min(now,identity.authenticatedAt??now)+externalHours*3600000;
    return Math.max(0, (identity.refreshToken ? deadline : Math.min(deadline,identity.expiresAt))-now);
  }
  const deadline = spaceSessionDeadline({
    now, authenticatedAt: identity.authenticatedAt, sessionExpiresAt: identity.sessionExpiresAt,
    accessExpiresAt: identity.expiresAt, canRefresh: !!identity.refreshToken,
  });
  return Math.max(0, deadline - now);
}
