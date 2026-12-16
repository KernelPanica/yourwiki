import type {SessionStore} from './types.ts';
export const sessionType = 'integrated' as const;
export const sessionStore: SessionStore = {
  configure() {}, put() {}, fence(record) { return record; },
  // Redis-only fences must never become authenticating local sessions after an image change.
  read(record) { return /^[a-f0-9]{64}$/.test(record.csrf_hash) ? record : null; },
  csrfSession() { return null; }, remove() {},
};
