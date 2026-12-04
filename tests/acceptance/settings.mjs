import { existsSync, readFileSync } from 'node:fs';
export const origin = (name, fallback) => {
  const u = new URL(process.env[`ACCEPTANCE_${name}_URL`] || fallback);
  if (!['http:', 'https:'].includes(u.protocol) || !['localhost','127.0.0.1','[::1]'].includes(u.hostname) || u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw new Error(`${name}: only a loopback HTTP(S) origin is allowed`);
  return u.origin;
};
export const origins = {wiki:origin('WIKI','http://127.0.0.1:3100'),space:origin('SPACE','http://127.0.0.1:3200'),task:origin('TASK','http://127.0.0.1:3000')};
export const local = existsSync(new URL('./fixtures/local.json',import.meta.url)) ? JSON.parse(readFileSync(new URL('./fixtures/local.json',import.meta.url),'utf8')) : {};
export const privateState = new URL('./.private/storage-state.json',import.meta.url).pathname;
export const runId = new Date().toISOString().replace(/[:.]/g,'-');
