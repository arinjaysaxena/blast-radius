// Run a task in a worker thread and get its result back as a promise.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

/** Message a worker posts back: its result, or the error that stopped it. */
export type WorkerReply<R> = { ok: true; result: R } | { ok: false; error: string };

/**
 * The built worker entry next to the running bundle (`dist/worker.js`), or null when running from sources
 * (tests, `tsx`), where only the sequential path is available.
 */
export function findWorkerScript(moduleUrl: string): string | null {
  try {
    const script = fileURLToPath(new URL('./worker.js', moduleUrl));
    return existsSync(script) ? script : null;
  } catch {
    return null; // not a file: URL
  }
}

/** Start `script` with `data` as its `workerData`; resolves with the posted result. */
export function runInWorker<R>(script: string, data: unknown): Promise<R> {
  return new Promise<R>((resolve, reject) => {
    const worker = new Worker(script, { workerData: data });
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      fn();
    };
    worker.once('message', (reply: WorkerReply<R>) => {
      finish(() => { if (reply.ok) resolve(reply.result); else reject(new Error(reply.error)); });
    });
    worker.once('error', (err) => { finish(() => { reject(err instanceof Error ? err : new Error(String(err))); }); });
    worker.once('exit', (code) => { finish(() => { reject(new Error(`worker exited with code ${String(code)} before replying`)); }); });
  });
}
