import assert from 'node:assert/strict';
import test from 'node:test';
import {ProviderLoop, runProviderWorkers} from '../src/providers/provider-loop.ts';

test('finish scheduling before workers start and report a failed scan to the caller', async () => {
  const scan = Promise.withResolvers<{scanned:number}>();
  let scans=0;
  const seen:string[]=[];
  const job = {async runOnce(){ seen.push('job'); return 'idle'; }};
  const loop = new ProviderLoop({
    async tick(){
      if (++scans === 1) return scan.promise;
      if (scans === 2) throw new Error('incomplete scan');
      return {scanned:0};
    }
  },job,job);
  const pending = loop.tick();
  await Promise.resolve();
  assert.deepEqual(seen,[]);
  scan.resolve({scanned:50});
  assert.equal(await pending,'idle');
  assert.deepEqual(seen,['job','job']);
  await assert.rejects(loop.tick(),/incomplete scan/);
  assert.equal(seen.length,2);
  assert.equal(await loop.tick(),'idle');
  assert.equal(seen.length,4);
});

test('stopping during a scan skips the remaining work', async () => {
  const stop = new AbortController();
  const worker={async runOnce(){throw new Error('unexpected worker execution');}};
  const loop = new ProviderLoop({async tick(){await Promise.resolve(); stop.abort(); return {scanned:1};}},worker,worker);
  assert.equal(await loop.tick(stop.signal),'idle');
});

test('start both long-lived workers before waiting and drain them on failure', async () => {
  const stop=new AbortController();
  const log:string[]=[];
  const fail=Promise.withResolvers<void>();
  const run=runProviderWorkers(stop,[
    {async run(signal){
      log.push('provider');
      await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));
      await new Promise<void>(resolve=>setImmediate(resolve));
      log.push('drained');
    }},
    {async run(){log.push('cache');await fail.promise;}}
  ]);
  assert.deepEqual(log,['provider','cache']);
  fail.reject(new Error('cache failed'));
  await assert.rejects(run,/cache failed/);
  assert.deepEqual(log,['provider','cache','drained']);
  assert.ok(stop.signal.aborted);
});
