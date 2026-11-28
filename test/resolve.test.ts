import { describe, expect, it } from 'vitest';
import { loadProject, packageFileMatcher, resolveUsages } from '../src/usage/index.js';
import type { CallSite } from '../src/model/types.js';
import { tmpDir, writeTree } from './helpers.js';

const LIB = {
  'node_modules/lib/package.json': JSON.stringify({ name: 'lib', version: '1.0.0', types: 'index.d.ts', exports: { '.': { types: './index.d.ts' }, './sub': { types: './sub.d.ts' } } }),
  'node_modules/lib/index.d.ts': [
    'export declare class Store { constructor(name: string); get(key: string): string; static create(): Store; readonly size: number }',
    'export interface Options { retries: number }',
    'export declare function parse(input: string, strict?: boolean): number;',
    'export declare const z: { string(): Str };',
    'export interface Str { email(opts?: { message: string }): Str; min(n: number): Str }',
    'export { Store as Cache };',
    'export default function main(): void;',
    'export declare namespace util { function pad(s: string): string }',
  ].join('\n'),
  'node_modules/lib/sub.d.ts': 'export declare function helper(x: number): number;\n',
};

function scan(files: Record<string, string>, tsconfig: object = { compilerOptions: { strict: true, module: 'nodenext', moduleResolution: 'nodenext', target: 'es2022', allowJs: true }, include: ['src'] }): CallSite[] {
  const d = tmpDir('br-resolve-');
  writeTree(d, { ...LIB, 'tsconfig.json': JSON.stringify(tsconfig), ...files });
  return resolveUsages(loadProject(d), 'lib');
}

/** Sites of `symbol` at exactly `path` (the export itself unless a member path is given). */
const at = (sites: CallSite[], symbol: string, path: string = symbol): CallSite[] => sites.filter((s) => s.symbol === symbol && (s.path ?? s.symbol) === path);

describe('resolveUsages', () => {
  it('resolves named imports, calls with arguments, and constructions', () => {
    const sites = scan({
      'src/a.ts': "import { parse, Store } from 'lib';\nconst n = parse('1', true);\nconst s = new Store('x');\ns.get('k');\n",
    });
    expect(at(sites, 'parse').map((s) => [s.usage, s.line])).toEqual([['import', 1], ['call', 2]]);
    expect(at(sites, 'parse').find((s) => s.usage === 'call')?.args).toEqual(["'1'", 'true']);
    expect(at(sites, 'Store').map((s) => s.usage)).toEqual(['import', 'construct']);
    const get = at(sites, 'Store', 'Store.get');
    expect(get).toHaveLength(1);
    expect(get[0]).toMatchObject({ usage: 'call', args: ["'k'"], line: 4 });
  });

  it('follows method chains through return types to the member that is used', () => {
    const sites = scan({
      'src/a.ts': "import { z } from 'lib';\nexport const e = z.string().email({ message: 'bad' }).min(1);\n",
    });
    expect(at(sites, 'z').map((s) => s.path ?? s.symbol)).toEqual(['z', 'z']);
    expect(at(sites, 'z', 'z.string')).toHaveLength(1);
    expect(at(sites, 'Str', 'Str.email')).toHaveLength(1);
    expect(at(sites, 'Str', 'Str.email')[0]?.args).toEqual(["{ message: 'bad' }"]);
    expect(at(sites, 'Str', 'Str.min')).toHaveLength(1);
  });

  it('reports the export name for aliased exports and aliased imports', () => {
    const sites = scan({ 'src/a.ts': "import { Cache as C, parse as p } from 'lib';\nnew C('a');\np('x');\n" });
    expect(at(sites, 'Cache').map((s) => s.usage)).toEqual(['import', 'construct']);
    expect(at(sites, 'parse').map((s) => s.usage)).toEqual(['import', 'call']);
  });

  it('handles default imports, namespace imports and namespace members', () => {
    const sites = scan({
      'src/a.ts': "import main from 'lib';\nimport * as ns from 'lib';\nmain();\nns.parse('1');\nns.util.pad('x');\nconst all = ns;\nvoid all;\n",
    });
    expect(at(sites, 'default').map((s) => s.usage)).toEqual(['import', 'call']);
    expect(at(sites, 'parse').map((s) => [s.usage, s.line])).toEqual([['call', 4]]);
    expect(at(sites, 'util', 'util.pad')).toHaveLength(1);
    expect(at(sites, '*').map((s) => s.line)).toEqual([6]);
  });

  it('records subpath imports with their module specifier', () => {
    const sites = scan({ 'src/a.ts': "import { helper } from 'lib/sub';\nhelper(1);\n" });
    expect(at(sites, 'helper').map((s) => [s.usage, s.module])).toEqual([['import', 'lib/sub'], ['call', 'lib/sub']]);
  });

  it('classifies type references, extends and implements', () => {
    const sites = scan({
      'src/a.ts': "import { Store, Options } from 'lib';\nexport class Mine extends Store implements Options { retries = 1 }\nexport let o: Options | undefined;\nexport type S = typeof Store;\n",
    });
    expect(at(sites, 'Store').map((s) => s.usage)).toEqual(['import', 'extends', 'type']);
    expect(at(sites, 'Options').map((s) => s.usage)).toEqual(['import', 'implements', 'type']);
  });

  it('resolves destructured dynamic imports and requires in JavaScript', () => {
    const sites = scan({
      'src/a.ts': "export async function f() {\n  const { parse } = await import('lib');\n  return parse('2');\n}\n",
      'src/b.js': "const { Store } = require('lib');\nnew Store('y');\n",
    });
    const a = sites.filter((s) => s.file === 'src/a.ts');
    expect(a.map((s) => s.usage)).toEqual(['import', 'call']);
    const b = sites.filter((s) => s.file === 'src/b.js');
    expect(b.map((s) => s.usage)).toEqual(['import', 'construct']);
  });

  it('does not attribute user symbols with the same names', () => {
    const sites = scan({ 'src/a.ts': "import { parse } from 'lib';\nconst local = { parse: 1 };\nfunction get() { return 1; }\nclass Store { get() { return 1; } }\nvoid parse; void local; void get; new Store().get();\n" });
    expect(at(sites, 'parse').map((s) => s.line)).toEqual([1, 5]);
    expect(at(sites, 'Store')).toHaveLength(0);
  });

  it('applies tsconfig paths per referenced project and reports a shared file once', () => {
    const d = tmpDir('br-resolve-');
    writeTree(d, {
      ...LIB,
      'tsconfig.json': JSON.stringify({ files: [], references: [{ path: './a' }, { path: './b' }] }),
      'a/tsconfig.json': JSON.stringify({ compilerOptions: { composite: true, module: 'nodenext', moduleResolution: 'nodenext' }, include: ['src'] }),
      'b/tsconfig.json': JSON.stringify({ compilerOptions: { composite: true, module: 'nodenext', moduleResolution: 'nodenext' }, include: ['../a/src', 'src'] }),
      'a/src/x.ts': "import { parse } from 'lib';\nparse('1');\n",
      'b/src/y.ts': "import { Store } from 'lib';\nnew Store('1');\n",
    });
    const sites = resolveUsages(loadProject(d), 'lib');
    expect(sites.map((s) => `${s.file}:${s.symbol}:${s.usage}`)).toEqual([
      'a/src/x.ts:parse:import', 'a/src/x.ts:parse:call', 'b/src/y.ts:Store:import', 'b/src/y.ts:Store:construct',
    ]);
  });

  it('treats extra package directories as the package', () => {
    const d = tmpDir('br-resolve-');
    writeTree(d, {
      'vendor/lib/index.d.ts': 'export declare function parse(s: string): number;\n',
      'tsconfig.json': JSON.stringify({ compilerOptions: { module: 'nodenext', moduleResolution: 'nodenext', paths: { lib: ['./vendor/lib/index.d.ts'] } }, include: ['src'] }),
      'src/a.ts': "import { parse } from 'lib';\nparse('1');\n",
    });
    expect(resolveUsages(loadProject(d), 'lib')).toHaveLength(0);
    expect(resolveUsages(loadProject(d), 'lib', { packageDirs: [`${d}/vendor/lib`] }).map((s) => s.usage)).toEqual(['import', 'call']);
  });

  it('returns nothing when the package is not installed', () => {
    const d = tmpDir('br-resolve-');
    writeTree(d, { 'tsconfig.json': '{"include":["src"]}', 'src/a.ts': "import { parse } from 'lib';\nparse('1');\n" });
    expect(resolveUsages(loadProject(d), 'lib')).toEqual([]);
  });
});

describe('packageFileMatcher', () => {
  it('matches installed, @types and scoped @types locations on any separator', () => {
    const m = packageFileMatcher('@s/pkg');
    expect(m('/p/node_modules/@s/pkg/index.d.ts')).toBe(true);
    expect(m('C:\\p\\node_modules\\@types\\s__pkg\\index.d.ts')).toBe(true);
    expect(m('/p/node_modules/@s/pkg-extra/index.d.ts')).toBe(false);
    expect(packageFileMatcher('lib')('/p/src/lib/a.ts')).toBe(false);
  });
});
