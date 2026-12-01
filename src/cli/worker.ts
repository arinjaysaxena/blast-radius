// Worker-thread entry: analyse one project directory and post the usage back. Built to dist/worker.js.
import { parentPort, workerData } from 'node:worker_threads';
import { analyseDirectory } from './run.js';
import type { DirectoryTask } from './run.js';
import type { WorkerReply } from './worker-client.js';
import type { Usage } from './workspaces.js';

interface Result {
  usage: Usage;
  warnings: string[];
}

function execute(task: DirectoryTask): WorkerReply<Result> {
  const warnings: string[] = [];
  try {
    const usage = analyseDirectory(task.opts, task.name, task.dirs, (m) => warnings.push(m));
    return { ok: true, result: { usage, warnings } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

parentPort?.postMessage(execute(workerData as DirectoryTask));
