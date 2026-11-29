import ts from 'typescript';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkUpgrade, createOverlayHost } from '../src/upgrade/index.js';
import { loadProject } from '../src/usage/index.js';
import { tmpDir, writeTree } from './helpers.js';

const pkgJson = (version: string, extra: object = {}): string =>
  JSON.stringify({ name: 'lib', version, types: 'index.d.ts', ...extra });

const OLD = {
  'package.json': pkgJson('1.0.0', { exports: { '.': { types: './index.d.ts' }, './sub': { types: './sub.d.ts' } } }),
  'index.d.ts': [
    'export declare class ZodError { errors: string[] }',
    'export interface Str { email(): Str; min(n: number): Str }',
    'export declare const z: { string(): Str };',
    'export declare function stable(x: number): number;',
  ].join('\n'),
  'sub.d.ts': 'export declare function helper(x: number): number;\n',
};

const NEW = {
  'package.json': pkgJson('2.0.0', { exports: { '.': { types: './index.d.ts' }, './sub': { types: './sub.d.ts' } } }),
  'index.d.ts': [
    'export declare class ZodError { issues: string[] }',
    'export interface Str { min(n: number, message: string): Str }',
    'export declare const z: { string(): Str };',
    'export declare function stable(x: number): number;',
  ].join('\n'),
  'sub.d.ts': 'export declare function helper(x: string): string;\n',
};

const TSCONFIG = JSON.stringify({
  compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', target: 'es2022', noEmit: true },
  include: ['src'],
});

interface Fixture {
  project: string;
  oldDir: string;
  newDir: string;
}

function fixture(src: Record<string, string>, installed?: Record<string, string>): Fixture {
  const root = tmpDir('br-upgrade-');
  const project = join(root, 'project');
  const oldDir = join(root, 'cache', 'lib', '1.0.0');
  const newDir = join(root, 'cache', 'lib', '2.0.0');
  writeTree(oldDir, OLD);
  writeTree(newDir, NEW);
  writeTree(project, { 'tsconfig.json': TSCONFIG, ...src, ...Object.fromEntries(Object.entries(installed ?? {}).map(([k, v]) => [`node_modules/lib/${k}`, v])) });
  return { project, oldDir, newDir };
}

const check = (f: Fixture) => checkUpgrade(loadProject(f.project), { pkg: 'lib', oldDir: f.oldDir, newDir: f.newDir });

describe('createOverlayHost', () => {
  it('resolves the package and its subpaths into the chosen directory, and everything else normally', () => {
    const f = fixture({ 'src/local.ts': 'export const x = 1;\n', 'src/a.ts': "import './local';\n" });
    const options: ts.CompilerOptions = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
    const host = createOverlayHost(options, { pkg: 'lib', packageDir: f.newDir });
    const importer = join(f.project, 'src', 'a.ts');
    const sf = ts.createSourceFile(importer, "import 'lib'; import 'lib/sub'; import './local';", ts.ScriptTarget.ES2022, true);
    const lits = sf.statements.map((s) => (s as ts.ImportDeclaration).moduleSpecifier as ts.StringLiteral);
    const [main, sub, local] = host.resolveModuleNameLiterals?.(lits, importer, undefined, options, sf, undefined) ?? [];
    const norm = (p: string | undefined): string | undefined => p?.replace(/\\/g, '/');
    expect(norm(main?.resolvedModule?.resolvedFileName)).toBe(`${norm(f.newDir)}/index.d.ts`);
    expect(norm(sub?.resolvedModule?.resolvedFileName)).toBe(`${norm(f.newDir)}/sub.d.ts`);
    expect(norm(local?.resolvedModule?.resolvedFileName)).toBe(`${norm(f.project)}/src/local.ts`);
  });

  it('does not redirect packages that merely share a name prefix', () => {
    const f = fixture({ 'src/a.ts': 'export {};\n' });
    const options: ts.CompilerOptions = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
    const host = createOverlayHost(options, { pkg: 'lib', packageDir: f.newDir });
    const importer = join(f.project, 'src', 'a.ts');
    const sf = ts.createSourceFile(importer, "import 'library';", ts.ScriptTarget.ES2022, true);
    const lit = (sf.statements[0] as ts.ImportDeclaration).moduleSpecifier as ts.StringLiteral;
    const [r] = host.resolveModuleNameLiterals?.([lit], importer, undefined, options, sf, undefined) ?? [];
    expect(r?.resolvedModule).toBeUndefined();
  });
});

describe('checkUpgrade', () => {
  const SRC = [
    "import { z, ZodError, stable } from 'lib';",
    "import { helper } from 'lib/sub';",
    "export const e = z.string().email();",
    "export const n = (err: ZodError) => err.errors.length;",
    "export const m = z.string().min(1);",
    "export const s = stable(1);",
    "export const h: number = helper(1);",
    "export const unrelated = 1;",
  ].join('\n');

  it('reports only diagnostics that the new version introduces, attributed to the package symbol used', () => {
    const f = fixture({ 'src/a.ts': `${SRC}\n` });
    const r = check(f);
    expect(r.filesChecked).toBe(1);
    expect(r.findings.map((x) => [x.file, x.line, x.code, x.path])).toEqual([
      ['src/a.ts', 3, 2339, 'Str.email'],
      ['src/a.ts', 4, 2339, 'ZodError.errors'],
      ['src/a.ts', 5, 2554, 'Str.min'],
      ['src/a.ts', 7, 2322, 'helper'],
      ['src/a.ts', 7, 2345, 'helper'],
    ]);
    expect(r.findings[0]?.message).toContain("'email'");
    expect(r.findings[0]?.symbol).toBe('Str');
    expect(r.findings[3]?.site.module).toBe('lib/sub');
    expect(r.unrelated).toBe(0);
  });

  it('ignores the installed copy: both sides come from the supplied directories', () => {
    // The installed version is a third, wildly different one; it must not influence the delta.
    const f = fixture({ 'src/a.ts': `${SRC}\n` }, { 'package.json': pkgJson('9.9.9'), 'index.d.ts': 'export declare const nothing: 1;\n' });
    expect(check(f).findings.map((x) => x.line)).toEqual([3, 4, 5, 7, 7]);
  });

  it('does not report errors that exist with both versions', () => {
    const f = fixture({ 'src/a.ts': `import { stable } from 'lib';\nexport const bad: string = stable(1);\nexport const alsoBad: number = 'x';\n` });
    const r = check(f);
    expect(r.findings).toEqual([]);
  });

  it('reports nothing when the upgrade is compatible', () => {
    const f = fixture({ 'src/a.ts': "import { stable } from 'lib';\nexport const ok = stable(2);\n" });
    expect(check(f).findings).toEqual([]);
  });

  it('only roots files that mention the package, but still checks what they import', () => {
    const f = fixture({
      'src/a.ts': "import { z } from 'lib';\nimport { value } from './b';\nexport const e = z.string().email();\nexport const v = value;\n",
      'src/b.ts': 'export const value: number = 1;\n',
      'src/c.ts': 'export const nothing: number = 2;\n',
    });
    const r = check(f);
    expect(r.filesChecked).toBe(1);
    expect(r.findings.map((x) => x.file)).toEqual(['src/a.ts']);
  });

  it('counts new diagnostics on lines that do not touch the package as unrelated', () => {
    const f = fixture({
      'src/a.ts': "import { z } from 'lib';\nexport const s = z.string();\n",
      'src/b.ts': "import { z } from 'lib';\nconst t = z.string();\nexport const far = 1;\n\n\n\nexport const w: typeof t extends { email(): unknown } ? string : number = 'x';\n",
    });
    const r = check(f);
    // With the old version `w` is `string`; with the new one it is `number`, so 'x' becomes an error far from any usage line.
    expect(r.findings).toEqual([]);
    expect(r.unrelated).toBe(1);
  });
});
