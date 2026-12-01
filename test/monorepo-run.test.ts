import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli/run.js';
import type { CallSite } from '../src/model/types.js';
import type { SemanticFinding, UpgradeResult } from '../src/upgrade/index.js';
import { analyseWorkspaces, mergeUsages, prefixUsage, withPrefix } from '../src/cli/workspaces.js';
import type { Usage } from '../src/cli/workspaces.js';
import { mapResolver } from './cli-fixtures.js';
import { tmpDir, writeTree } from './helpers.js';

const kit = (version: string): string => join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'packages', 'kit', version);

const site = (file: string): CallSite => ({ file, line: 1, column: 1, symbol: 'dropsParam', kind: 'use', text: 'dropsParam()' });
const finding = (file: string): SemanticFinding => ({ file, line: 1, column: 1, endLine: 1, code: 2554, message: 'm', symbol: 'dropsParam', path: 'dropsParam', site: site(file) });
const upgrade = (file: string): UpgradeResult => ({ findings: [finding(file)], filesChecked: 2, unrelated: 1, sites: [site(file)] });

describe('workspace usage merging', () => {
  it('prefixes paths but leaves root paths alone', () => {
    expect(withPrefix('packages/a', 'src/x.ts')).toBe('packages/a/src/x.ts');
    expect(withPrefix('.', 'src/x.ts')).toBe('src/x.ts');
    const u: Usage = { sites: [site('src/x.ts')], upgrade: upgrade('src/x.ts') };
    expect(prefixUsage('.', u)).toBe(u);
    const p = prefixUsage('packages/a', u);
    expect(p.sites[0]?.file).toBe('packages/a/src/x.ts');
    expect(p.upgrade?.findings[0]?.file).toBe('packages/a/src/x.ts');
    expect(p.upgrade?.findings[0]?.site.file).toBe('packages/a/src/x.ts');
    expect(u.sites[0]?.file).toBe('src/x.ts');
  });

  it('sums the semantic counters and keeps null when no workspace type-checked', () => {
    const merged = mergeUsages([{ sites: [site('a')], upgrade: upgrade('a') }, { sites: [site('b')], upgrade: null }, { sites: [], upgrade: upgrade('c') }]);
    expect(merged.sites.map((s) => s.file)).toEqual(['a', 'b']);
    expect(merged.upgrade).toMatchObject({ filesChecked: 4, unrelated: 2 });
    expect(merged.upgrade?.findings.map((f) => f.file)).toEqual(['a', 'c']);
    expect(mergeUsages([{ sites: [], upgrade: null }]).upgrade).toBeNull();
  });
});

describe('analyseWorkspaces', () => {
  const tree = (): string => {
    const root = tmpDir('br-mono-');
    writeTree(root, {
      'package.json': JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }),
      // A root config that includes no workspace source must not hide the workspaces.
      'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true }, include: ['scripts'] }),
      'scripts/noop.ts': 'export const noop = 1;\n',
      'packages/app/package.json': JSON.stringify({ name: '@m/app', dependencies: { kit: '^1.0.0' } }),
      'packages/app/tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, module: 'nodenext', moduleResolution: 'nodenext' }, include: ['src'] }),
      'packages/app/src/index.ts': "import { dropsParam } from 'kit';\ndropsParam('a', 2);\n",
      'packages/lib/package.json': JSON.stringify({ name: '@m/lib', devDependencies: { kit: '^1.0.0' } }),
      'packages/lib/src/use.ts': "import { dropsParam } from 'kit';\nexport const r = dropsParam('b', 3);\n",
      'packages/other/package.json': JSON.stringify({ name: '@m/other' }),
      'packages/other/src/index.ts': "export const x = 1;\n",
    });
    return root;
  };

  it("analyses only the workspaces that depend on the package, in directory order", async () => {
    const seen: string[] = [];
    const scan = await analyseWorkspaces(tree(), 'kit', (dir) => {
      seen.push(dir.split(/[\\/]/).slice(-1)[0] ?? '');
      return { sites: [site('src/f.ts')], upgrade: null };
    });
    expect(seen).toEqual(['app', 'lib']);
    expect(scan?.analysed).toEqual(['packages/app', 'packages/lib']);
    expect(scan?.usage.sites.map((s) => s.file)).toEqual(['packages/app/src/f.ts', 'packages/lib/src/f.ts']);
  });

  it("returns null for a directory that declares no workspaces", async () => {
    const root = tmpDir('br-single-');
    writeTree(root, { 'package.json': JSON.stringify({ name: 'solo', dependencies: { kit: '1' } }) });
    expect(await analyseWorkspaces(root, 'kit', () => ({ sites: [], upgrade: null }))).toBeNull();
  });

  it('reports findings from every workspace with repository-relative paths', async () => {
    const root = tree();
    const warnings: string[] = [];
    const { report } = await run(
      { old: 'old', new: 'new', project: root, format: 'json' },
      { resolver: mapResolver({ old: kit('1.0.0'), new: kit('2.0.0') }), warn: (m) => warnings.push(m) },
    );
    const files = new Set(report.findings.map((f) => f.file));
    expect(files).toEqual(new Set(['packages/app/src/index.ts', 'packages/lib/src/use.ts']));
    expect(warnings.filter((w) => w.includes('no workspace'))).toEqual([]);
  });

  it('warns when no workspace depends on the package', async () => {
    const root = tmpDir('br-none-');
    writeTree(root, {
      'package.json': JSON.stringify({ name: 'root', workspaces: ['packages/*'] }),
      'packages/a/package.json': JSON.stringify({ name: 'a' }),
    });
    const warnings: string[] = [];
    const { report } = await run(
      { old: 'old', new: 'new', project: root, format: 'json' },
      { resolver: mapResolver({ old: kit('1.0.0'), new: kit('2.0.0') }), warn: (m) => warnings.push(m) },
    );
    expect(report.findings).toEqual([]);
    expect(warnings.some((w) => w.includes('no workspace'))).toBe(true);
  });
});
