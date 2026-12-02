import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/index.js';
import { parseArgs } from '../src/cli/args.js';
import { loadPackage } from '../src/extract/index.js';
import type { LoadedPackage } from '../src/extract/index.js';
import { breakingCount, renderBumps } from '../src/action/bumps.js';
import { main as actionMain } from '../src/action/index.js';
import type { ApiChange, Report } from '../src/model/types.js';
import { exceedsThreshold } from '../src/report/exit.js';
import { analyseTransitive, findLeakedDependencies, isLeaked, splitSpecifier, symbolKey } from '../src/transitive/index.js';
import { mapResolver, pkgDir, project } from './cli-fixtures.js';
import { tmpDir, writeTree } from './helpers.js';

/** An in-memory package with an `index.d.ts` plus optional extra declaration files. */
const mem = (index: string, dependencies: Record<string, string>, extra: Record<string, string> = {}, name = 'lib'): LoadedPackage => ({
  name, version: '1.0.0', dependencies,
  files: { '/index.d.ts': index, ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [`/${k}`, v])) },
  entries: [{ subpath: '.', file: 'index.d.ts' }],
});

describe('splitSpecifier', () => {
  it.each([
    ['zod', 'zod', '.'],
    ['zod/v4', 'zod', './v4'],
    ['@scope/pkg', '@scope/pkg', '.'],
    ['@scope/pkg/deep/er', '@scope/pkg', './deep/er'],
  ])('%s', (spec, name, subpath) => {
    expect(splitSpecifier(spec)).toEqual({ name, subpath });
  });
  it.each(['./local', '../up', '/abs', 'node:fs', 'fs', 'path', '@scope'])('ignores %s', (spec) => {
    expect(splitSpecifier(spec)).toBeUndefined();
  });
});

describe('findLeakedDependencies', () => {
  it('collects named, default, namespace, re-exported and import() references', () => {
    const leaks = findLeakedDependencies(mem([
      "import { A, B as Renamed } from 'dep-a';",
      "import Def from 'dep-b';",
      "import * as NS from 'dep-c';",
      "export { Z as Y } from 'dep-d';",
      "export * from 'dep-e';",
      "export declare const x: import('dep-f').Deep.Type;",
      "export declare const y: import('dep-g');",
      "import type { T } from 'dep-a/sub';",
    ].join('\n'), { 'dep-a': '^1', 'dep-b': '^1', 'dep-c': '^1', 'dep-d': '^1', 'dep-e': '^1', 'dep-f': '^1', 'dep-g': '^1' }));
    const by = Object.fromEntries(leaks.map((l) => [l.name, l.symbols]));
    expect(by['dep-a']).toEqual(['./sub#T', 'A', 'B']);
    expect(by['dep-b']).toEqual(['default']);
    expect(by['dep-c']).toEqual(['*']);
    expect(by['dep-d']).toEqual(['Z']);
    expect(by['dep-e']).toEqual(['*']);
    expect(by['dep-f']).toEqual(['Deep']);
    expect(by['dep-g']).toEqual(['*']);
  });

  it('ignores devDependencies, builtins, itself and undeclared modules', () => {
    const leaks = findLeakedDependencies(mem("import { A } from 'dev-only';\nimport { B } from 'lib';\nimport { C } from 'node:fs';\nimport { D } from 'undeclared';\nimport { E } from 'real';", { real: '^1' }));
    expect(leaks.map((l) => l.name)).toEqual(['real']);
  });

  it('follows relative imports from the entry and skips unreachable files', () => {
    const leaks = findLeakedDependencies(mem(
      "export * from './a.js';\nexport * from './dir';",
      { reachable: '^1', viaindex: '^1', orphan: '^1' },
      {
        'a.d.ts': "import { R } from 'reachable';\nexport type X = R;",
        'dir/index.d.ts': "import { V } from 'viaindex';\nexport type Y = V;",
        'orphan.d.ts': "import { O } from 'orphan';\nexport type Z = O;",
      },
    ));
    expect(leaks.map((l) => [l.name, l.files])).toEqual([['reachable', ['a.d.ts']], ['viaindex', ['dir/index.d.ts']]]);
  });

  it('terminates on import cycles', () => {
    const leaks = findLeakedDependencies(mem("export * from './a';\nimport { X } from 'dep';", { dep: '^1' }, { 'a.d.ts': "export * from './index';" }));
    expect(leaks).toHaveLength(1);
  });
});

describe('isLeaked and symbolKey', () => {
  const change = (name: string): ApiChange => ({ name, change: 'changed', breaking: true, kind: 'function', reasons: [] });
  it('maps member and subpath names to the exported symbol', () => {
    expect(symbolKey('Store.fetch')).toBe('Store');
    expect(symbolKey('./sub#Store.static x')).toBe('./sub#Store');
    expect(symbolKey('plain')).toBe('plain');
  });
  it('matches by symbol, by member owner and by star import of the same module only', () => {
    expect(isLeaked(change('A'), new Set(['A']))).toBe(true);
    expect(isLeaked(change('A.member'), new Set(['A']))).toBe(true);
    expect(isLeaked(change('B'), new Set(['A']))).toBe(false);
    expect(isLeaked(change('B'), new Set(['*']))).toBe(true);
    expect(isLeaked(change('./sub#B'), new Set(['*']))).toBe(false);
    expect(isLeaked(change('./sub#B'), new Set(['./sub#*']))).toBe(true);
  });
});

const DEP_V3 = 'export interface Schema { parse(x: unknown): string }\nexport interface Other { a: string }\nexport function unused(): void;\n';
const DEP_V4 = 'export interface Schema { parse(x: unknown, strict: boolean): string }\nexport interface Other { a: number }\n';

/** A dep package directory with its own package.json (pkgDir would work too, but needs no extras here). */
const dep = (version: string, dts: string): string => pkgDir('dep', version, dts);

function lib(version: string, range: string, extraManifest: Record<string, unknown> = {}): string {
  const d = tmpDir('br-lib-');
  writeTree(d, {
    'package.json': JSON.stringify({ name: 'lib', version, types: 'index.d.ts', dependencies: { dep: range }, ...extraManifest }),
    'index.d.ts': "import type { Schema } from 'dep';\nexport declare function make(): Schema;\n",
  });
  return d;
}

const resolverFor = () => mapResolver({
  'dep@^3.0.0': { dir: dep('3.1.0', DEP_V3), label: 'dep@^3.0.0', name: 'dep', version: '3.1.0', source: 'local' },
  'dep@^4.0.0': { dir: dep('4.0.0', DEP_V4), label: 'dep@^4.0.0', name: 'dep', version: '4.0.0', source: 'local' },
});

describe('analyseTransitive', () => {
  it('reports breaking changes to imported symbols only', async () => {
    const out = await analyseTransitive(loadPackage(lib('1.0.0', '^3.0.0')), loadPackage(lib('2.0.0', '^4.0.0')), { resolver: resolverFor() });
    expect(out).toHaveLength(1);
    const [impact] = out;
    expect(impact).toMatchObject({ dependency: 'dep', fromRange: '^3.0.0', toRange: '^4.0.0', from: '3.1.0', to: '4.0.0', symbols: ['Schema'], via: ['index.d.ts'] });
    // `Other.a` and the removed `unused` break too, but lib's types never mention them.
    expect(impact?.breaking.map((c) => symbolKey(c.name))).toEqual(['Schema']);
  });

  it('skips unchanged ranges, added and removed dependencies', async () => {
    const warnings: string[] = [];
    const resolver = mapResolver({});
    const same = await analyseTransitive(loadPackage(lib('1.0.0', '^3.0.0')), loadPackage(lib('1.0.1', '^3.0.0')), { resolver, warn: (m) => warnings.push(m) });
    const gone = await analyseTransitive(loadPackage(lib('1.0.0', '^3.0.0')), loadPackage(lib('2.0.0', '^3.0.0', { dependencies: {} })), { resolver, warn: (m) => warnings.push(m) });
    expect([same, gone, warnings]).toEqual([[], [], []]);
  });

  it('reports nothing when both ranges resolve to the same version', async () => {
    const dir = dep('3.1.0', DEP_V3);
    const resolver = mapResolver({
      'dep@^3.0.0': { dir, label: 'a', name: 'dep', version: '3.1.0', source: 'local' },
      'dep@^3.1.0': { dir, label: 'b', name: 'dep', version: '3.1.0', source: 'local' },
    });
    expect(await analyseTransitive(loadPackage(lib('1.0.0', '^3.0.0')), loadPackage(lib('1.0.1', '^3.1.0')), { resolver })).toEqual([]);
  });

  it('warns about non-semver ranges and unresolvable dependencies instead of failing', async () => {
    const warnings: string[] = [];
    const opts = { resolver: mapResolver({}), warn: (m: string) => warnings.push(m) };
    expect(await analyseTransitive(loadPackage(lib('1.0.0', 'github:org/dep')), loadPackage(lib('2.0.0', '^4.0.0')), opts)).toEqual([]);
    expect(await analyseTransitive(loadPackage(lib('1.0.0', '^3.0.0')), loadPackage(lib('2.0.0', '^4.0.0')), opts)).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining('only semver ranges'), expect.stringContaining('dep: could not compare ^3.0.0 with ^4.0.0: no such package')]);
  });
});

describe('transitive findings in the CLI', () => {
  const run = async (args: string[]): Promise<{ code: number; out: string; err: string }> => {
    const out: string[] = [];
    const err: string[] = [];
    const resolver = mapResolver({
      old: lib('1.0.0', '^3.0.0'), new: lib('2.0.0', '^4.0.0'),
      'dep@^3.0.0': { dir: dep('3.1.0', DEP_V3), label: 'x', name: 'dep', version: '3.1.0', source: 'local' },
      'dep@^4.0.0': { dir: dep('4.0.0', DEP_V4), label: 'y', name: 'dep', version: '4.0.0', source: 'local' },
    });
    const code = await main(['old', 'new', ...args], { log: (m) => out.push(m), warn: (m) => err.push(m), resolver });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('prints the leaked breaking change even though the package API itself is unchanged', async () => {
    const { code, out } = await run([]);
    expect(code).toBe(0);
    expect(out).toContain('No public API changes detected.');
    expect(out).toContain('Breaking changes in dependencies exposed by its types');
    expect(out).toContain('dep 3.1.0 → 4.0.0 (declared ^3.0.0 → ^4.0.0)');
    expect(out).toContain('exposed by index.d.ts');
    expect(out).toContain('Schema');
    expect(out).not.toContain('unused');
  });

  it('fails --fail-on-breaking because of the leaked break', async () => {
    expect((await run(['--fail-on-breaking'])).code).toBe(1);
  });

  it('--no-transitive turns the analysis off', async () => {
    const r = await run(['--no-transitive', '--fail-on-breaking']);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('dependencies exposed');
  });

  it('adds a transitive array to the JSON report and a section to markdown and html', async () => {
    const json = JSON.parse((await run(['--format', 'json'])).out) as { transitive: { dependency: string; breaking: { name: string }[] }[] };
    expect(json.transitive.map((t) => t.dependency)).toEqual(['dep']);
    expect(json.transitive[0]?.breaking.map((c) => c.name)).toEqual(['Schema.parse']);
    const md = (await run(['--format', 'md'])).out;
    expect(md).toContain('### Breaking changes in dependencies exposed by its types');
    expect(md).toContain('`Schema.parse`');
    const html = (await run(['--format', 'html'])).out;
    expect(html).toContain('Breaking changes in dependencies exposed by its types');
  });

  it('omits the field when nothing leaks', async () => {
    const json = JSON.parse((await run(['--no-transitive', '--format', 'json'])).out) as Record<string, unknown>;
    expect('transitive' in json).toBe(false);
  });
});

describe('exceedsThreshold with transitive impacts', () => {
  it('counts them as breaking', () => {
    const base = { summary: { breaking: 0, confirmed: 0 }, findings: [], changes: [] } as never;
    const withT = { ...(base as object), transitive: [{}] } as never;
    expect(exceedsThreshold(base, 'breaking')).toBe(false);
    expect(exceedsThreshold(withT, 'breaking')).toBe(true);
  });
});

describe('--no-transitive flag', () => {
  it('is parsed', () => {
    expect(parseArgs(['a', 'b']).transitive).toBe(true);
    expect(parseArgs(['a', 'b', '--no-transitive']).transitive).toBe(false);
  });
});

describe('GitHub Action with transitive impacts', () => {
  const emptySummary = { total: 0, breaking: 0, added: 0, removed: 0, renamed: 0, changed: 0, impactedSymbols: 0, callSites: 0, findings: 0, confirmed: 0 };
  const breakingChange: ApiChange = { name: 'Schema.parse', change: 'changed', breaking: true, kind: 'interface', reasons: ['parameter added'] };
  const report = (over: Partial<Report>): Report => ({
    schemaVersion: 1, package: 'lib', from: '1.0.0', to: '2.0.0', scanned: true, summary: emptySummary,
    changes: [], impacted: [], untouched: [], findings: [], semantic: null, ...over,
  });
  const leaked = report({ transitive: [{ dependency: 'dep', fromRange: '^3', toRange: '^4', from: '3.1.0', to: '4.0.0', via: ['index.d.ts'], symbols: ['Schema'], breaking: [breakingChange, breakingChange] }] });
  const bump = (name: string) => ({ name, from: '1.0.0', to: '2.0.0', dev: false });

  it('counts leaked breaks in the verdict, the open section and the failure count', () => {
    const analysis = { lockfile: 'package-lock.json', results: [{ bump: bump('lib'), report: leaked }, { bump: bump('calm'), report: report({}) }] };
    expect(breakingCount(analysis)).toBe(2);
    const md = renderBumps(analysis);
    expect(md).toContain('1 with breaking changes');
    expect(md).toContain('| 2 breaking (2 via dependencies) |');
    expect(md).toContain('<details open>');
    expect(md).toContain('| no API changes |');
    expect(md).toContain('Breaking changes in dependencies exposed by its types');
  });

  it('fails the single-package run for a leaked break even with no API change of its own', async () => {
    const resolver = mapResolver({
      old: lib('1.0.0', '^3.0.0'), new: lib('2.0.0', '^4.0.0'),
      'dep@^3.0.0': { dir: dep('3.1.0', DEP_V3), label: 'x', name: 'dep', version: '3.1.0', source: 'local' },
      'dep@^4.0.0': { dir: dep('4.0.0', DEP_V4), label: 'y', name: 'dep', version: '4.0.0', source: 'local' },
    });
    const lines: string[] = [];
    const code = await actionMain({ INPUT_OLD: 'old', INPUT_NEW: 'new', INPUT_PROJECT: project(), INPUT_FAIL_ON_BREAKING: 'true', INPUT_DRY_RUN: 'true' }, { resolver, log: (m) => lines.push(m) });
    expect(lines.join('\n')).toContain('Breaking changes in dependencies exposed by its types');
    expect(code).toBe(1);
  });
});
