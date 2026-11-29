import { describe, expect, it } from 'vitest';
import { LockfileError, cleanPnpmVersion, diffLockfiles, directRanges, directVersions } from '../src/action/lockfile.js';
import type { Manifest } from '../src/action/lockfile.js';

const manifest = (deps: Record<string, string>, dev: Record<string, string> = {}): Manifest => ({ dependencies: deps, devDependencies: dev });

const npmLock = (v: Record<string, string>, version = 3): string =>
  JSON.stringify({
    lockfileVersion: version,
    packages: {
      '': { name: 'app' },
      ...Object.fromEntries(Object.entries(v).map(([n, ver]) => [`node_modules/${n}`, { version: ver }])),
      'node_modules/zod/node_modules/nested': { version: '9.9.9' },
      'node_modules/linked': { resolved: '../linked', link: true, version: '0.0.0' },
    },
  });

const npmLockV1 = (v: Record<string, string>): string =>
  JSON.stringify({ lockfileVersion: 1, dependencies: Object.fromEntries(Object.entries(v).map(([n, ver]) => [n, { version: ver }])) });

const pnpmV9 = (v: Record<string, string>): string =>
  ['lockfileVersion: 9.0', 'importers:', '  .:', '    dependencies:', ...Object.entries(v).flatMap(([n, ver]) => [`      '${n}':`, `        specifier: ^1.0.0`, `        version: ${ver}`])].join('\n');

const pnpmV5 = (v: Record<string, string>): string =>
  ['lockfileVersion: 5.4', 'specifiers:', '  zod: ^3.0.0', 'dependencies:', ...Object.entries(v).map(([n, ver]) => `  ${n}: ${ver}`)].join('\n');

const yarnClassic = (entries: [string, string][]): string =>
  ['# yarn lockfile v1', '', ...entries.flatMap(([desc, version]) => [`${desc}:`, `  version "${version}"`, '  resolved "https://registry.yarnpkg.com/x"', ''])].join('\n');

const yarnBerry = (entries: [string, string][]): string =>
  ['__metadata:', '  version: 6', '', ...entries.flatMap(([desc, version]) => [`"${desc}":`, `  version: ${version}`, '  resolution: x', ''])].join('\n');

describe('directRanges', () => {
  it('merges every dependency group', () => {
    const r = directRanges({ dependencies: { a: '^1' }, devDependencies: { b: '^2' }, optionalDependencies: { c: '^3' } });
    expect([...r.keys()].sort()).toEqual(['a', 'b', 'c']);
  });
});

describe('directVersions', () => {
  const m = manifest({ zod: '^3.0.0', '@scope/pkg': '^1.0.0' }, { vitest: '^1.0.0' });

  it('reads top-level packages from npm v3 and v1 lockfiles and ignores nested and linked ones', () => {
    const want = new Map([['zod', '3.23.8'], ['@scope/pkg', '1.2.3']]);
    expect(directVersions('npm', npmLock({ zod: '3.23.8', '@scope/pkg': '1.2.3', other: '1.0.0' }), m)).toEqual(want);
    expect(directVersions('npm', npmLockV1({ zod: '3.23.8', '@scope/pkg': '1.2.3' }), m)).toEqual(want);
    expect(directVersions('npm', npmLock({}), manifest({ linked: '*' })).size).toBe(0);
  });

  it('reads pnpm v9 importers and v5 top-level dependencies, stripping peer suffixes', () => {
    expect(directVersions('pnpm', pnpmV9({ zod: '3.23.8(react@18.2.0)', '@scope/pkg': '1.2.3' }), m)).toEqual(new Map([['zod', '3.23.8'], ['@scope/pkg', '1.2.3']]));
    expect(directVersions('pnpm', pnpmV5({ zod: '/zod/3.23.8_react@18.2.0' }), m)).toEqual(new Map([['zod', '3.23.8']]));
  });

  it('resolves yarn classic and berry descriptors against manifest ranges', () => {
    const classic = yarnClassic([['"@scope/pkg@^1.0.0", "@scope/pkg@^1.1.0"', '1.2.3'], ['zod@^3.0.0', '3.23.8']]);
    const want = new Map([['zod', '3.23.8'], ['@scope/pkg', '1.2.3']]);
    expect(directVersions('yarn', classic, m)).toEqual(want);
    const berry = yarnBerry([['@scope/pkg@npm:^1.0.0', '1.2.3'], ['zod@npm:^3.0.0', '3.23.8']]);
    expect(directVersions('yarn', berry, m)).toEqual(want);
  });

  it('rejects malformed lockfiles with a readable error', () => {
    expect(() => directVersions('npm', '{nope', m)).toThrow(LockfileError);
    expect(() => directVersions('pnpm', 'a: [', m)).toThrow(/not valid YAML/);
    expect(() => directVersions('npm', '[]', m)).toThrow(/unexpected shape/);
  });
});

describe('cleanPnpmVersion', () => {
  it('normalises the version spellings pnpm has used', () => {
    expect(cleanPnpmVersion('4.17.21', 'lodash')).toBe('4.17.21');
    expect(cleanPnpmVersion('/lodash/4.17.21', 'lodash')).toBe('4.17.21');
    expect(cleanPnpmVersion('lodash@4.17.21', 'lodash')).toBe('4.17.21');
    expect(cleanPnpmVersion('4.0.0-beta.1(react@18.0.0)', 'x')).toBe('4.0.0-beta.1');
    expect(cleanPnpmVersion('link:../lib', 'lib')).toBeUndefined();
    expect(cleanPnpmVersion('github.com/a/b/abc123', 'b')).toBeUndefined();
  });
});

describe('diffLockfiles', () => {
  it('reports bumped direct dependencies, sorted, and skips added, removed and unchanged ones', () => {
    const base = { lock: npmLock({ zod: '3.23.8', uuid: '8.3.2', chalk: '4.1.2', gone: '1.0.0' }), manifest: manifest({ zod: '^3.0.0', uuid: '^8.0.0', chalk: '^4.0.0', gone: '^1.0.0' }) };
    const head = { lock: npmLock({ zod: '4.0.0', uuid: '9.0.0', chalk: '4.1.2', fresh: '1.0.0' }), manifest: manifest({ zod: '^4.0.0', chalk: '^4.0.0', fresh: '^1.0.0' }, { uuid: '^9.0.0' }) };
    expect(diffLockfiles('npm', base, head)).toEqual([
      { name: 'uuid', from: '8.3.2', to: '9.0.0', dev: true },
      { name: 'zod', from: '3.23.8', to: '4.0.0', dev: false },
    ]);
  });

  it('works across yarn and pnpm formats the same way', () => {
    const y = diffLockfiles(
      'yarn',
      { lock: yarnClassic([['zod@^3.0.0', '3.23.8']]), manifest: manifest({ zod: '^3.0.0' }) },
      { lock: yarnClassic([['zod@^4.0.0', '4.0.0']]), manifest: manifest({ zod: '^4.0.0' }) },
    );
    const p = diffLockfiles('pnpm', { lock: pnpmV9({ zod: '3.23.8' }), manifest: manifest({ zod: '^1' }) }, { lock: pnpmV9({ zod: '4.0.0' }), manifest: manifest({ zod: '^1' }) });
    expect(y).toEqual(p);
    expect(y).toEqual([{ name: 'zod', from: '3.23.8', to: '4.0.0', dev: false }]);
  });
});
