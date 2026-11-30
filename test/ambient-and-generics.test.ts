import { describe, expect, test } from 'vitest';
import { diffPackages } from '../src/diff/index.js';
import { extractApisFromFiles, extractPackage, loadPackage } from '../src/extract/index.js';
import { changeAffectsSite } from '../src/usage/map.js';
import { mergeFindings } from '../src/report/merge.js';
import type { ApiChange, CallSite } from '../src/model/types.js';
import { pkgDir } from './cli-fixtures.js';
import { entryFor, mustEntry, tmpDir, writeTree } from './helpers.js';

const ambientPkg = (version: string, body: string): string => {
  const d = tmpDir('br-ambient-');
  writeTree(d, { 'package.json': JSON.stringify({ name: 'dates', version, typings: './typings.d.ts' }), 'typings.d.ts': body });
  return d;
};

describe('script-style typings (declare module blocks)', () => {
  const OLD = `
interface Locale { code: string }
declare module 'dates' {
  function add(date: Date | number, n: number): Date
  function gone(): void
  export { add, gone }
}
declare module 'dates/add' {
  import { add } from 'dates'
  export default add
}
`;
  const NEW = `
declare module 'dates' {
  export function add<D extends Date>(date: D | number | string, n: number): D
  export function extra(): void
}
`;

  test('extracts the exports of the ambient module named after the package', () => {
    const api = extractPackage(ambientPkg('1.0.0', OLD)).api;
    expect(Object.keys(api).sort()).toEqual(['add', 'gone']);
    expect(api['add']?.kind).toBe('function');
  });

  test('the two versions do not merge into one ambient module', () => {
    const changes = diffPackages(loadPackage(ambientPkg('1.0.0', OLD)), loadPackage(ambientPkg('2.0.0', NEW)));
    expect(mustEntry(changes, 'gone')).toMatchObject({ change: 'removed', breaking: true });
    expect(mustEntry(changes, 'extra')).toMatchObject({ change: 'added', breaking: false });
  });

  test('a generic that widens a parameter and narrows the return is compatible', () => {
    const changes = diffPackages(loadPackage(ambientPkg('1.0.0', OLD)), loadPackage(ambientPkg('2.0.0', NEW)));
    expect(entryFor(changes, 'add')?.breaking ?? false).toBe(false);
  });
});

describe('generic signatures', () => {
  const diff = (a: string, b: string, name: string) =>
    diffPackages(loadPackage(pkgDir('g', '1.0.0', a)), loadPackage(pkgDir('g', '2.0.0', b))).find((c) => c.name === name) ?? { name, breaking: false, rules: [] as string[] };

  test('adding a type parameter to a non-generic function does not break callers', () => {
    expect(diff('export declare function f(a: Date): Date', 'export declare function f<D extends Date>(a: D): D', 'f').breaking).toBe(false);
  });

  test('adding a required type parameter to a generic function breaks explicit type arguments', () => {
    const c = diff('export declare function f<T>(a: T): T', 'export declare function f<T, U>(a: T): T', 'f');
    expect(c.rules).toContain('type-parameter-added');
  });

  test('a constraint that no longer covers the old argument type is breaking', () => {
    const c = diff('export declare function f(a: string): void', 'export declare function f<T extends number>(a: T): void', 'f');
    expect(c.rules).toContain('parameter-type-narrowed');
  });

  test('a nested type parameter is judged conservatively', () => {
    const c = diff('export declare function f(a: Date[]): void', 'export declare function f<D extends Date>(a: D[]): void', 'f');
    expect(c.breaking).toBe(true);
  });
});

describe('one program for many entries', () => {
  const files = {
    '/shared.d.ts': 'export interface Opts { a: string }\nexport declare const base: number;',
    '/one.d.ts': "export { Opts } from './shared';\nexport declare function one(o: import('./shared').Opts): void;",
    '/two.d.ts': "export * from './shared';\nexport declare const two: string;",
  };

  test('returns one API per entry, in order, equal to extracting each alone', () => {
    const [one, two] = extractApisFromFiles(files, ['/one.d.ts', '/two.d.ts'], 'multi');
    expect(Object.keys(one ?? {}).sort()).toEqual(['Opts', 'one']);
    expect(Object.keys(two ?? {}).sort()).toEqual(['Opts', 'base', 'two']);
    expect(extractApisFromFiles(files, ['/two.d.ts'], 'multi')[0]).toEqual(two);
  });

  test('an entry that is not a module yields an empty API instead of failing', () => {
    expect(extractApisFromFiles({ '/x.d.ts': 'declare const g: number;' }, ['/x.d.ts'])[0]).toEqual({});
  });
});

describe('changeAffectsSite', () => {
  test.each([
    ['make', { symbol: 'make' }, true],
    ['Schema.errors', { symbol: 'Schema', path: 'Schema.errors' }, true],
    ['Schema.errors', { symbol: 'Schema', path: 'Schema' }, false],
    ['Schema.errors', { symbol: 'Schema', path: 'Schema.errors.length' }, true],
    ['Schema.error', { symbol: 'Schema', path: 'Schema.errors' }, false],
    ['Schema.errors', { symbol: 'Schema' }, true],
    ['Schema.errors', { symbol: 'Schema', usage: 'import' }, false],
    ['Schema.errors', { symbol: 'Schema', usage: 'construct' }, false],
    ['Schema', { symbol: 'Schema', usage: 'construct' }, true],
    ['./sub#helper', { symbol: 'helper', path: 'helper' }, true],
    ['other', { symbol: 'make', path: 'make' }, false],
  ] as const)('%s vs %j', (name, site, expected) => {
    expect(changeAffectsSite(name, site)).toBe(expected);
  });
});

describe('ambient-only packages (@types/node style)', () => {
  const pkg = (version: string, files: Record<string, string>): string => {
    const d = tmpDir('br-ambient-many-');
    writeTree(d, { 'package.json': JSON.stringify({ name: '@types/rt', version, types: 'index.d.ts' }), ...files });
    return d;
  };
  const OLD = {
    'index.d.ts': '/// <reference path="fs.d.ts" />\n/// <reference path="path.d.ts" />\n',
    'fs.d.ts': `declare module 'fs' {
  import { Sep } from 'path';
  export function read(p: string, enc?: string): string;
  export function sync(): void;
  export const sep: Sep;
}
declare module 'node:fs' { export * from 'fs'; }`,
    'path.d.ts': "declare module 'path' { export type Sep = '/' | '\\\\'; export function join(...p: string[]): string; }",
  };
  const NEW = {
    'index.d.ts': OLD['index.d.ts'],
    'fs.d.ts': `declare module 'fs' {
  import { Sep } from 'path';
  export function read(p: string, enc: string): string;
  export const sep: Sep;
  export function fresh(): void;
}
declare module 'node:fs' { export * from 'fs'; }`,
    'path.d.ts': OLD['path.d.ts'],
  };

  test('each declared module is diffed under its own name, once', () => {
    const changes = diffPackages(loadPackage(pkg('1.0.0', OLD)), loadPackage(pkg('2.0.0', NEW)));
    expect(mustEntry(changes, 'fs#sync')).toMatchObject({ change: 'removed', breaking: true });
    expect(mustEntry(changes, 'fs#read').rules).toContain('parameter-now-required');
    expect(mustEntry(changes, 'fs#fresh')).toMatchObject({ change: 'added', breaking: false });
    expect(changes.some((c) => c.name.startsWith('node:fs#'))).toBe(false);
  });

  test('imports between ambient modules still resolve inside one version', () => {
    // `sep: Sep` is unchanged and `Sep` lives in another ambient module, so no change may be reported for it.
    const changes = diffPackages(loadPackage(pkg('1.0.0', OLD)), loadPackage(pkg('2.0.0', NEW)));
    expect(entryFor(changes, 'fs#sep')).toBeUndefined();
    expect(changes.some((c) => c.name.startsWith('path#'))).toBe(false);
  });
});

describe('mergeFindings', () => {
  const change = (name: string): ApiChange => ({ name, change: 'removed', breaking: true, kind: 'variable', reasons: ['member "m" removed'] });
  const site = (over: Partial<CallSite>): CallSite => ({ file: 'a.ts', line: 3, column: 5, symbol: 'Opt', kind: 'use', text: 'x', usage: 'reference', ...over });

  test('a root export mirrored by a subpath entry yields one finding per site', () => {
    const f = mergeFindings([change('./esm.mjs#Opt.m'), change('Opt.m')], [site({ path: 'Opt.m' })], []);
    expect(f).toHaveLength(1);
    expect(f[0]?.structural?.reasons).toEqual(['member "m" removed']);
  });

  test('a member change is not reported on the import or construction of its owner', () => {
    const f = mergeFindings([change('Opt.m')], [site({ usage: 'import', kind: 'import' }), site({ usage: 'construct', column: 9 })], []);
    expect(f).toEqual([]);
  });
});
