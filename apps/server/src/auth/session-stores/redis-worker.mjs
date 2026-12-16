import {parentPort, workerData} from 'node:worker_threads';
import {createClient} from '@redis/client';
const client = createClient({url: workerData.url, socket: {connectTimeout: 2000, reconnectStrategy: false}, disableOfflineQueue: true});
client.on('error', () => {});
let pending;
async function connected() {
  if (client.isReady) return;
  if (!pending) pending = client.connect().finally(() => {pending = undefined;});
  await pending;
}
parentPort.on('message', async ({operation, key, record, shared}) => {
  let response;
  try {
    await connected();
    let value;
    if (operation === 'ping') value = await client.ping();
    else if (operation === 'put') {
      const ttl = record.expires_at - Date.now();
      value = ttl > 0 ? await client.multi().set(key,JSON.stringify(record),{PX:ttl}).set(key.slice(0,-64)+'csrf:'+record.csrf_hash,record.token_hash,{PX:ttl}).exec() : await client.del(key);
    } else if (operation === 'get') value = await client.get(key);
    else if (operation === 'csrf') value = await client.get(key.slice(0,-64)+'csrf:'+key.slice(-64));
    else if (operation === 'remove') {
      const stored=await client.get(key);let proof;try{proof=JSON.parse(stored)?.csrf_hash;}catch{}
      const keys=[key];if(typeof proof==='string'&&/^[a-f0-9]{64}$/.test(proof))keys.push(key.slice(0,-64)+'csrf:'+proof);
      value=await client.del(keys);
    }
    else throw new Error('Unknown operation');
    response = {ok: true, value};
  } catch { response = {ok: false}; }
  const bytes = new TextEncoder().encode(JSON.stringify(response));
  const state = new Int32Array(shared, 0, 1);
  if (bytes.length > 65536) Atomics.store(state, 0, -1);
  else {new Uint8Array(shared, 4, bytes.length).set(bytes); Atomics.store(state, 0, bytes.length);}
  Atomics.notify(state, 0);
});
