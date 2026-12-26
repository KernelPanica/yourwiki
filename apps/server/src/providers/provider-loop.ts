import {setTimeout as delay} from 'node:timers/promises';
import {IdlePoll} from '../idle-poll.ts';

type SourceWorker = {runOnce(signal?: AbortSignal): Promise<string>};
type Scheduler = {tick(): Promise<{scanned:number}> | {scanned:number}};
type BackgroundWorker = {run(signal: AbortSignal): Promise<void>};

/** Keep both loops alive concurrently. Drain work before closing their shared storage. */
export async function runProviderWorkers(controller: AbortController, workers: readonly BackgroundWorker[]) {
  const running = workers.map(async worker => worker.run(controller.signal));
  try {
    await Promise.all(running);
  } finally {
    controller.abort();
    await Promise.allSettled(running);
  }
}

/** Rotate across source queues, processing just one job at a time. */
export class ProviderLoop {
  private scheduler: Scheduler;
  private workers: SourceWorker[];
  private next = 0;
  private busy = false;
  private scanning = false;

  constructor(scheduler: Scheduler, outgoing: SourceWorker, incoming: SourceWorker,
    ...others: (SourceWorker | undefined)[]) {
    this.scheduler = scheduler;
    this.workers = [outgoing, incoming, ...others.filter(worker => worker !== undefined)];
  }

  async tick(signal?: AbortSignal): Promise<'idle' | 'worked'> {
    if (this.busy) throw new Error('Provider loop is already running');
    if (signal?.aborted) return 'idle';
    this.busy = true;
    try {
      // A scan of not-yet-due bindings is still progress through the catalogue.
      const scheduled = await this.scheduler.tick();
      this.scanning = scheduled.scanned > 0;
      const first = this.next;
      this.next = (this.next + 1) % this.workers.length;
      for (let offset = 0; offset < this.workers.length; offset++) {
        if (signal?.aborted) return 'idle';
        if (await this.workers[(first + offset) % this.workers.length].runOnce(signal) !== 'idle') return 'worked';
      }
      return 'idle';
    } finally {
      this.busy = false;
    }
  }

  async run(signal: AbortSignal): Promise<void> {
    const idle = new IdlePoll();
    while (!signal.aborted) {
      const result = await this.tick(signal);
      if (signal.aborted) return;
      const mayBackOff = result === 'idle' && !this.scanning;
      const wait = idle.next(mayBackOff);
      try {
        await delay(mayBackOff ? wait : result === 'idle' ? 250 : 10, undefined, {signal});
      } catch {
        if (!signal.aborted) throw new Error('Provider polling failed');
      }
    }
  }
}
