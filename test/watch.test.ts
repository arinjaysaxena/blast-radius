import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UsageError, main, parseArgs } from '../src/cli/index.js';
import type { WatchFn } from '../src/cli/index.js';
import { isIgnored, nodeWatch, watchDirs } from '../src/cli/watch.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir } from './cli-fixtures.js';
import { tmpDir } from './helpers.js';

/** A watcher whose events the test fires by hand. */
function fakeWatcher(): { watch: WatchFn; fire: (dir: string, file: string) => void; closed: string[]; watched: string[] } {
  const listeners = new Map<string, (file: string) => void>();
  const closed: string[] = [];
  const watched: string[] = [];
  return {
    watch: (dir, onChange) => {
      listeners.set(dir, onChange);
      watched.push(dir);
      return { close: () => { closed.push(dir); } };
    },
    fire: (dir, file) => { listeners.get(dir)?.(file); },
    closed,
    watched,
  };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('watchDirs', () => {
  it('debounces a burst of events into one run and reports the distinct files', async () => {
    const w = fakeWatcher();
    const ctl = new AbortController();
    const runs: string[][] = [];
    const done = watchDirs({ dirs: ['/pkg'], watch: w.watch, signal: ctl.signal, debounceMs: 20, onChange: (c) => { runs.push(c); return Promise.resolve(); } });
    for (const f of ['b.d.ts', 'a.d.ts', 'b.d.ts']) w.fire(resolve('/pkg'), f);
    await sleep(80);
    expect(runs).toEqual([[resolve('/pkg/a.d.ts'), resolve('/pkg/b.d.ts')]]);
    ctl.abort();
    await done;
    expect(w.closed).toEqual([resolve('/pkg')]);
  });

  it('serialises runs: changes during a run cause exactly one follow-up run', async () => {
    const w = fakeWatcher();
    const ctl = new AbortController();
    let active = 0;
    let maxActive = 0;
    const runs: number[] = [];
    const done = watchDirs({
      dirs: ['/pkg'], watch: w.watch, signal: ctl.signal, debounceMs: 5,
      onChange: async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        runs.push(runs.length);
        if (runs.length === 1) {
          w.fire(resolve('/pkg'), 'x.d.ts');
          w.fire(resolve('/pkg'), 'y.d.ts');
          await sleep(40);
        }
        active--;
      },
    });
    w.fire(resolve('/pkg'), 'first.d.ts');
    await sleep(150);
    ctl.abort();
    await done;
    expect(runs).toHaveLength(2);
    expect(maxActive).toBe(1);
  });

  it('ignores dependency folders, VCS data and explicitly ignored files, and survives a failing run', async () => {
    const w = fakeWatcher();
    const ctl = new AbortController();
    const errors: unknown[] = [];
    let runs = 0;
    const out = resolve('/pkg/report.json');
    const done = watchDirs({
      dirs: ['/pkg'], watch: w.watch, signal: ctl.signal, debounceMs: 5, ignore: [out],
      onChange: () => { runs++; return Promise.reject(new Error('boom')); },
      onError: (e) => errors.push(e),
    });
    for (const f of ['node_modules/x/index.d.ts', '.git/HEAD', 'report.json']) w.fire(resolve('/pkg'), f);
    await sleep(40);
    expect(runs).toBe(0);
    w.fire(resolve('/pkg'), 'src/index.d.ts');
    await sleep(40);
    w.fire(resolve('/pkg'), 'src/index.d.ts');
    await sleep(40);
    expect(runs).toBe(2);
    expect(errors).toHaveLength(2);
    ctl.abort();
    await done;
  });

  it('resolves immediately for a signal that is already aborted and ignores late events', async () => {
    const w = fakeWatcher();
    const ctl = new AbortController();
    ctl.abort();
    let runs = 0;
    await watchDirs({ dirs: ['/a', '/b'], watch: w.watch, signal: ctl.signal, debounceMs: 1, onChange: () => { runs++; return Promise.resolve(); } });
    w.fire(resolve('/a'), 'x');
    await sleep(20);
    expect(runs).toBe(0);
    expect(w.closed).toHaveLength(2);
  });
});

describe('isIgnored', () => {
  it('matches path segments, not substrings', () => {
    expect(isIgnored(join('lib', 'node_modules', 'a.js'), [])).toBe(true);
    expect(isIgnored(join('lib', 'my_node_modules_notes.md'), [])).toBe(false);
    expect(isIgnored('/x/y.json', ['/x/y.json'])).toBe(true);
  });
});

describe('--watch', () => {
  it('requires a local package and a file target for non-text formats', () => {
    expect(() => parseArgs(['lodash@4.0.0', 'lodash@5.0.0', '--watch'])).toThrow(UsageError);
    expect(() => parseArgs(['lodash@4.0.0', 'lodash@5.0.0', '--watch'])).toThrow(/local package/);
    expect(() => parseArgs(['./a', './b', '--watch', '--format', 'json'])).toThrow(/needs --out/);
    expect(parseArgs(['./a', 'lodash@5.0.0', '--watch']).watch).toBe(true);
    expect(parseArgs(['./a', './b', '--watch', '--format', 'sarif', '--out', 'r.sarif']).watch).toBe(true);
  });

  it('analyses once, re-runs on a change and stops on abort', async () => {
    const oldDir = pkgDir('lib', '1.0.0', OLD_DTS);
    const newDir = pkgDir('lib', '2.0.0', NEW_DTS);
    const cwd = tmpDir('br-watchcwd-');
    const w = fakeWatcher();
    const ctl = new AbortController();
    const out: string[] = [];
    const err: string[] = [];
    const exit = main(['./old', './new', '--watch', '--no-color'], {
      cwd, log: (m) => out.push(m), warn: (m) => err.push(m),
      resolver: mapResolver({ './old': oldDir, './new': newDir }),
      watch: w.watch, signal: ctl.signal, debounceMs: 5,
    });
    await sleep(500);
    expect(out).toHaveLength(1);
    expect(w.watched.sort()).toEqual([resolve(cwd, 'new'), resolve(cwd, 'old')].sort());

    writeFileSync(join(newDir, 'index.d.ts'), NEW_DTS + 'export const added: 1;\n');
    w.fire(resolve(cwd, 'new'), 'index.d.ts');
    await sleep(500);
    expect(out).toHaveLength(2);
    expect(out[1]).toContain('added');
    expect(err.join('\n')).toMatch(/watching .*old.*new/);
    expect(err.join('\n')).toContain('change detected (1 file), re-running');

    ctl.abort();
    expect(await exit).toBe(0);
  });

  it('keeps watching after a failed analysis', async () => {
    const cwd = tmpDir('br-watchcwd-');
    const w = fakeWatcher();
    const ctl = new AbortController();
    const err: string[] = [];
    const exit = main(['./old', './missing', '--watch'], {
      cwd, log: () => undefined, warn: (m) => err.push(m),
      resolver: mapResolver({ './old': pkgDir('lib', '1.0.0', OLD_DTS) }),
      watch: w.watch, signal: ctl.signal, debounceMs: 5,
    });
    await sleep(300);
    expect(err.some((m) => m.startsWith('error: no such package: ./missing'))).toBe(true);
    expect(w.watched).toHaveLength(2);
    ctl.abort();
    expect(await exit).toBe(0);
  });
});

describe('nodeWatch', () => {
  it('reports a file created in a nested directory', async () => {
    const dir = tmpDir('br-realwatch-');
    mkdirSync(join(dir, 'nested'));
    const seen: string[] = [];
    const handle = nodeWatch(dir, (f) => seen.push(f));
    try {
      await sleep(100);
      writeFileSync(join(dir, 'nested', 'index.d.ts'), 'export {};\n');
      for (let i = 0; i < 60 && seen.length === 0; i++) await sleep(50);
      expect(seen.some((f) => f.endsWith('index.d.ts') || f === 'nested')).toBe(true);
    } finally {
      handle.close();
    }
  });
});
