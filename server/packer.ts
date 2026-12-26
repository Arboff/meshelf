import { freemem } from 'node:os';
import { Worker } from 'node:worker_threads';

/** What preparing a model takes at most, in bytes. */
const PER_TRIANGLE = 115, BASE = 24 * 1024 * 1024;
/** After a model with more triangles than this the worker starts anew, which gives its memory back at once. */
const LARGE = 200_000;

interface Job {
  id: string;
  triangles: number;
  from: string;
  to: string;
  resolve: (file: string | null) => void;
  reject: (error: Error) => void;
}

/** Makes the compact copies of models, one after the other: several large ones at once could fill the memory. */
export class Packer {
  private queue: Job[] = [];
  private jobs = new Map<string, Promise<string | null>>();
  private worker: Worker | null = null;
  private busy = false;
  private rest: NodeJS.Timeout | undefined;

  /**
   * Resolves with the file, or null when there is not enough memory to make it. A model that someone
   * is waiting for goes before the ones that are only prepared for later.
   */
  pack(job: Omit<Job, 'resolve' | 'reject'>, waiting: boolean): Promise<string | null> {
    let work = this.jobs.get(job.id);
    if (!work) {
      work = new Promise((resolve, reject) => this.queue.push({ ...job, resolve, reject }));
      this.jobs.set(job.id, work);
      work.catch(() => {}).finally(() => this.jobs.delete(job.id));
    }
    const at = waiting ? this.queue.findIndex((q) => q.id === job.id) : -1;
    if (at > 0) this.queue.unshift(...this.queue.splice(at, 1));
    this.next();
    return work;
  }

  private next(): void {
    if (this.busy) return;
    clearTimeout(this.rest);
    const job = this.queue.shift();
    if (!job) {
      this.rest = setTimeout(() => this.stop(), 1000);
      this.rest.unref();
      return;
    }
    if (BASE + job.triangles * PER_TRIANGLE > spareMemory()) {
      job.resolve(null);
      return this.next();
    }
    this.busy = true;
    // An error nobody listens for would end the server, also when it comes while the worker rests.
    const worker = (this.worker ??= new Worker(new URL('./pack.worker.ts', import.meta.url)).on('error', () => {}));
    const done = (error: Error | null) => {
      worker.off('message', onMessage).off('error', done).off('exit', onExit);
      this.busy = false;
      if (error || job.triangles > LARGE) this.stop();
      if (error) job.reject(error);
      else job.resolve(job.to);
      this.next();
    };
    // Node sends messages of its own when it runs in watch mode.
    const onMessage = (reply: { done?: true; problem?: string }) => {
      if (reply.done) done(reply.problem === undefined ? null : new Error(reply.problem));
    };
    const onExit = () => done(new Error('The model could not be prepared.'));
    worker.on('message', onMessage).on('error', done).on('exit', onExit);
    worker.postMessage({ from: job.from, to: job.to });
  }

  private stop() {
    void this.worker?.terminate();
    this.worker = null;
  }
}

/** What can still be used without the system ending the server, also when its container has a limit. */
function spareMemory() {
  const limit = process.constrainedMemory();
  return limit > 0 ? Math.min(freemem(), limit - process.memoryUsage.rss()) : freemem();
}
