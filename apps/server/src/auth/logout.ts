import type { FastifyInstance, FastifyRequest } from 'fastify';
import { errorEnvelope } from '../errors.ts';
import { validCsrf, type SessionIdentity } from './session-credentials.ts';

const cookieName = 'yourwiki_v2_session';
export const sessionCookieHeader=(origin:string,token:string,age:number)=>`${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${origin.startsWith('https:')?'; Secure':''}`;
export function sessionCookie(request: FastifyRequest): string {
  const values = (request.headers.cookie ?? '').split(';').map(value => value.trim())
    .filter(value => value.startsWith(cookieName + '='));
  return values.length === 1 ? values[0].slice(cookieName.length + 1) : '';
}

interface BrowserSessions {
  authenticate(token: string): SessionIdentity | null | Promise<SessionIdentity | null>;
  revoke(token: string): void | Promise<void>;
}

export function registerLogout(app: FastifyInstance, origin: string, sessions: BrowserSessions) {
  app.post('/api/auth/logout', async (request, reply) => {
    const token = sessionCookie(request), session = await sessions.authenticate(token);
    if (!session) return reply.code(401).send(errorEnvelope('SESSION_REQUIRED', request.id));
    if (request.headers.origin !== origin || typeof request.headers['x-csrf-token'] !== 'string' || !validCsrf(session, request.headers['x-csrf-token'])) {
      return reply.code(403).send(errorEnvelope('CSRF_REJECTED', request.id));
    }
    await sessions.revoke(token);
    return reply.header('set-cookie', sessionCookieHeader(origin, '', 0)).code(204).send();
  });
}
