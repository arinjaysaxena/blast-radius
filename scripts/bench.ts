// `npm run bench`: time the pipeline stages on the real packages of the e2e suite. Needs network on a cold cache.
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { diffPackages } from '../src/diff/index.js';
import { loadPackage } from '../src/extract/index.js';
import { createResolver } from '../src/cli/index.js';
import { CASES } from '../test/e2e/cases.js';

const cacheRoot = process.env['BLAST_E2E_CACHE'] ?? join(tmpdir(), 'blast-radius-e2e-cache');
const resolver = createResolver({ cacheRoot });

const ms = (n: number): string => `${Math.round(n)} ms`.padStart(9);

async function timed<T>(fn: () => T | Promise<T>): Promise<[T, number]> {
  const t = performance.now();
  const value = await fn();
  return [value, performance.now() - t];
}

const rows: string[] = [];
for (const c of CASES) {
  const [[a, b], tResolve] = await timed(() => Promise.all([resolver.resolve(c.old), resolver.resolve(c.new)]));
  const [[oldPkg, newPkg], tLoad] = await timed(() => [loadPackage(a.dir), loadPackage(b.dir)] as const);
  const [changes, tDiff] = await timed(() => diffPackages(oldPkg, newPkg));
  const breaking = changes.filter((x) => x.breaking).length;
  rows.push(
    `${c.id.padEnd(22)} ${String(oldPkg.entries.length + newPkg.entries.length).padStart(5)} entries  ${String(changes.length).padStart(5)} changes  ${String(breaking).padStart(4)} breaking` +
      `   fetch ${ms(tResolve)}   read ${ms(tLoad)}   diff ${ms(tDiff)}`,
  );
}
console.log(rows.join('\n'));
