import {readFileSync} from 'node:fs';
import {Worker} from 'node:worker_threads';
import type {SessionStore, SessionRecord} from './types.ts';
export const sessionType = 'redis' as const;
let worker: Worker | undefined;
let namespace: string;
let pendingCommands=0;
const timeout = 5000;
// Cold worker startup also loads the Redis client. Session reads still fail closed after 5 s.
const startupTimeout = 60_000;
function connection() {
  const direct = process.env.YOURWIKI_SESSION_URL, file = process.env.YOURWIKI_SESSION_URL_FILE;
  if (direct && file) throw new Error('Configure one session URL source');
  const url = file ? readFileSync(file, 'utf8').trim() : direct;
  const prefix = process.env.YOURWIKI_SESSION_NAMESPACE;
  if (!url || !prefix || !/^[A-Za-z0-9_-]{1,128}$/.test(prefix)) throw new Error('Redis sessions require YOURWIKI_SESSION_URL[_FILE] and YOURWIKI_SESSION_NAMESPACE');
  const parsed = new URL(url);
  if (!['redis:', 'rediss:'].includes(parsed.protocol)) throw new Error('Invalid session Redis URL');
  namespace = 'yourwiki:session:' + prefix + ':';
  return url;
}
// Worker notifications are awaited without blocking the application event loop.
// A bounded wait fails closed; no local cache is used, including during Redis outages.
async function command(operation: string, hash: string, record?: SessionRecord, waitMs = timeout): Promise<unknown> {
  if (!worker) {
    worker = new Worker(new URL('./redis-worker.mjs', import.meta.url), {workerData: {url: connection()}, execArgv: []});
    const started=worker;
    worker.on('error', () => {if(worker===started)worker = undefined;});
    worker.unref();
  }
  const owner=worker;owner.ref();pendingCommands++;
  try {
  const shared = new SharedArrayBuffer(65540), state = new Int32Array(shared, 0, 1);
  worker.postMessage({operation, key: namespace + hash, record, shared});
  if (await Atomics.waitAsync(state, 0, 0, waitMs).value === 'timed-out') {
    await owner.terminate(); if(worker===owner)worker = undefined;
    throw new Error('Session store unavailable');
  }
  const length = Atomics.load(state, 0);
  if (length < 0 || length > 65536) throw new Error('Session store unavailable');
  const response = JSON.parse(new TextDecoder().decode(new Uint8Array(shared, 4, length)));
  if (!response.ok) throw new Error('Session store unavailable');
  return response.value;
  } finally {pendingCommands--;if(!pendingCommands)owner.unref();}
}
export const sessionStore: SessionStore = {
  async configure() { (await command('ping','health',undefined,startupTimeout)); },
  async put(record) { (await command('put', record.token_hash, record)); },
  fence(record) { return {...record, csrf_hash:'!redis'}; },
  async read(fence) {
    if(fence.csrf_hash!=='!redis')return null;
    const stored=(await command('get',fence.token_hash));
    if(typeof stored!=='string')return null;
    let record:SessionRecord;
    try{record=JSON.parse(stored);}catch{return null;}
    if(!record||record.token_hash!==fence.token_hash||record.user_id!==fence.user_id||record.auth_version!==fence.auth_version||record.expires_at!==fence.expires_at||typeof record.csrf_hash!=='string'||!/^[a-f0-9]{64}$/.test(record.csrf_hash))return null;
    return record;
  },
  async csrfSession(proof) {
    const value=(await command('csrf',proof));
    return typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)?value:null;
  },
  async remove(hash) { (await command('remove', hash)); },
};
