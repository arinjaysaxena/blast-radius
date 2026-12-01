import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseArgs, run } from '../src/cli/index.js';
import { DiffCache, ENGINE_VERSION, diffPackagesCached, fingerprintPackage } from '../src/diff/index.js';
import { loadPackage } from '../src/extract/index.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir } from './cli-fixtures.js';
import { tmpDir } from './helpers.js';

const load = (version: string, dts: string): ReturnType<typeof loadPackage> => loadPackage(pkgDir('lib', version, dts));

describe('fingerprintPackage', () => {
  it('is stable for equal content and changes with any declaration, version or entry change', () => {
    const a = fingerprintPackage(load('1.0.0', OLD_DTS));
    expect(fingerprintPackage(load('1.0.0', OLD_DTS))).toBe(a);
    expect(fingerprintPackage(load('1.0.0', OLD_DTS + '// edit\n'))).not.toBe(a);
    expect(fingerprintPackage(load('1.0.1', OLD_DTS))).not.toBe(a);
  });
});

describe('DiffCache', () => {
  it('computes once, then serves the stored diff', () => {
    const cache = new DiffCache(tmpDir('br-diffcache-'));
    const [o, n] = [load('1.0.0', OLD_DTS), load('2.0.0', NEW_DTS)];
    const first = diffPackagesCached(o, n, cache);
    expect(first.hit).toBe(false);
    expect(first.changes.some((c) => c.name === 'parse' && c.breaking)).toBe(true);
    const second = diffPackagesCached(o, n, cache);
    expect(second.hit).toBe(true);
    expect(second.changes).toEqual(first.changes);
    expect(cache.size()).toBe(1);
  });

  it('does not reuse a diff for different content, or for the same versions swapped', () => {
    const cache = new DiffCache(tmpDir('br-diffcache-'));
    const [o, n] = [load('1.0.0', OLD_DTS), load('2.0.0', NEW_DTS)];
    diffPackagesCached(o, n, cache);
    expect(diffPackagesCached(n, o, cache).hit).toBe(false);
    expect(diffPackagesCached(o, load('2.0.0', NEW_DTS + 'export const added: 1;\n'), cache).hit).toBe(false);
    expect(cache.size()).toBe(3);
  });

  it('treats corrupt, truncated and foreign entries as misses and heals them', () => {
    const root = tmpDir('br-diffcache-');
    const cache = new DiffCache(root);
    const [o, n] = [load('1.0.0', OLD_DTS), load('2.0.0', NEW_DTS)];
    const key = cache.key(o, n);
    const file = join(root, 'diffs', `${key}.json`);
    diffPackagesCached(o, n, cache);

    const stored = readFileSync(file, 'utf8');
    for (const bad of ['{not json', '[]', JSON.stringify({ engine: ENGINE_VERSION + 1, typescript: 'x', key, changes: [] }), stored.replace(key, 'f'.repeat(64)), JSON.stringify({ ...JSON.parse(stored), changes: [{ name: 1 }] })]) {
      writeFileSync(file, bad);
      expect(cache.get(key)).toBeUndefined();
      expect(diffPackagesCached(o, n, cache).hit).toBe(false);
      expect(diffPackagesCached(o, n, cache).hit).toBe(true);
    }
  });

  it('never fails an analysis when the cache location is unwritable', () => {
    const blocker = join(tmpDir('br-diffcache-'), 'file');
    writeFileSync(blocker, 'x');
    const cache = new DiffCache(blocker); // a file where the directory should be
    const [o, n] = [load('1.0.0', OLD_DTS), load('2.0.0', NEW_DTS)];
    expect(diffPackagesCached(o, n, cache).hit).toBe(false);
    expect(diffPackagesCached(o, n, cache).hit).toBe(false);
    expect(cache.size()).toBe(0);
  });

  it('clears everything and leaves no temporary files behind', () => {
    const root = tmpDir('br-diffcache-');
    const cache = new DiffCache(root);
    diffPackagesCached(load('1.0.0', OLD_DTS), load('2.0.0', NEW_DTS), cache);
    expect(readdirSync(join(root, 'diffs')).every((f) => f.endsWith('.json'))).toBe(true);
    expect(cache.clear()).toBe(1);
    expect(cache.size()).toBe(0);
  });
});

describe('run with a diff cache', () => {
  it('reuses the cached diff on the second run', async () => {
    const root = tmpDir('br-diffcache-');
    const cache = new DiffCache(root);
    const resolver = mapResolver({ 'lib@1': pkgDir('lib', '1.0.0', OLD_DTS), 'lib@2': pkgDir('lib', '2.0.0', NEW_DTS) });
    const opts = { old: 'lib@1', new: 'lib@2', project: null, format: 'json' as const };
    const first = await run(opts, { resolver, diffCache: cache });
    expect(first.report.summary.breaking).toBeGreaterThan(0);

    // Prove the second run reads the stored entry: plant a marker reason in it.
    const file = join(root, 'diffs', readdirSync(join(root, 'diffs'))[0] ?? '');
    const env = JSON.parse(readFileSync(file, 'utf8')) as { changes: { name: string; reasons: string[] }[] };
    env.changes.find((c) => c.name === 'parse')?.reasons.push('planted marker');
    writeFileSync(file, JSON.stringify(env));
    const second = await run(opts, { resolver, diffCache: cache });
    expect(second.text).toContain('planted marker');

    const uncached = await run(opts, { resolver });
    expect(uncached.text).not.toContain('planted marker');
    expect(JSON.parse(uncached.text)).toEqual(JSON.parse(first.text));
  });
});

describe('--no-cache', () => {
  it('is parsed and defaults to off', () => {
    expect(parseArgs(['a', 'b']).noCache).toBe(false);
    expect(parseArgs(['a', 'b', '--no-cache']).noCache).toBe(true);
  });
});
