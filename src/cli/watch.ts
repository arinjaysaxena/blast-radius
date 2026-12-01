// Watch mode: re-run an analysis whenever files under the watched directories change.
import { watch as fsWatch } from 'node:fs';
import { resolve, sep } from 'node:path';

export interface WatchHandle {
  close(): void;
}

/** Starts watching `dir` recursively and reports each changed path (relative to `dir` when known). */
export type WatchFn = (dir: string, onChange: (file: string) => void) => WatchHandle;

/** Directory names whose contents never trigger a re-run: installed dependencies, VCS data and caches. */
const IGNORED_SEGMENTS = new Set(['node_modules', '.git', '.blast-radius']);

/** Recursive `fs.watch` (native on macOS and Windows, and on Linux since Node 20). */
export const nodeWatch: WatchFn = (dir, onChange) => {
  const watcher = fsWatch(dir, { recursive: true }, (_event, file) => { onChange(file ?? ''); });
  // A vanished directory or exhausted watcher limit surfaces as an error event; losing the watch must not crash the process.
  watcher.on('error', () => { watcher.close(); });
  return { close: () => { watcher.close(); } };
};

export interface WatchOptions {
  /** Directories to watch. */
  dirs: readonly string[];
  /** Runs the analysis; receives the changed paths (absolute) that triggered it. Errors are passed to `onError`. */
  onChange: (changed: string[]) => Promise<void>;
  onError?: (error: unknown) => void;
  watch?: WatchFn;
  /** Quiet period after the last event before running, so a burst of writes yields one run. Default 200ms. */
  debounceMs?: number;
  /** Absolute paths that never trigger a run, such as the report file the analysis itself writes. */
  ignore?: readonly string[];
  /** Stops watching and resolves the returned promise. */
  signal: AbortSignal;
}

/** True when `path` is inside an ignored directory or is one of the explicitly ignored files. */
export function isIgnored(path: string, explicit: readonly string[]): boolean {
  if (explicit.includes(path)) return true;
  return path.split(sep).some((segment) => IGNORED_SEGMENTS.has(segment));
}

/**
 * Watch `dirs` until `signal` aborts. Runs are serialised: changes that arrive while a run is in flight are collected
 * and trigger exactly one further run once it finishes.
 */
export function watchDirs(opts: WatchOptions): Promise<void> {
  const watch = opts.watch ?? nodeWatch;
  const debounceMs = opts.debounceMs ?? 200;
  const ignore = (opts.ignore ?? []).map((p) => resolve(p));
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let stopped = false;

  const drain = async (): Promise<void> => {
    if (running) return; // the in-flight run re-checks `pending` when it finishes
    running = true;
    try {
      while (pending.size > 0 && !stopped) {
        const changed = [...pending].sort();
        pending.clear();
        try {
          await opts.onChange(changed);
        } catch (e) {
          opts.onError?.(e);
        }
      }
    } finally {
      running = false;
    }
  };

  const handles = opts.dirs.map((dir) => {
    const root = resolve(dir);
    return watch(root, (file) => {
      if (stopped) return;
      const abs = file ? resolve(root, file) : root;
      if (isIgnored(abs.slice(root.length), []) || isIgnored(abs, ignore)) return;
      pending.add(abs);
      clearTimeout(timer);
      timer = setTimeout(() => { void drain(); }, debounceMs);
    });
  });

  return new Promise<void>((done) => {
    const stop = (): void => {
      stopped = true;
      clearTimeout(timer);
      for (const h of handles) h.close();
      done();
    };
    if (opts.signal.aborted) stop();
    else opts.signal.addEventListener('abort', stop, { once: true });
  });
}
