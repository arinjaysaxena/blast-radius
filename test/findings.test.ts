import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/index.js';
import type { ApiChange, CallSite } from '../src/model/types.js';
import { buildReport, mergeFindings, renderMarkdown } from '../src/report/index.js';
import type { SemanticFinding } from '../src/upgrade/index.js';
import { mapResolver, pkgDir } from './cli-fixtures.js';
import { tmpDir, writeTree } from './helpers.js';

const change = (over: Partial<ApiChange>): ApiChange => ({ name: 'f', change: 'changed', breaking: true, kind: 'function', reasons: ['parameter added'], ...over });
const site = (over: Partial<CallSite>): CallSite => ({ file: 'src/a.ts', line: 3, column: 5, symbol: 'f', kind: 'use', text: 'f()', usage: 'call', ...over });
const sem = (over: Partial<SemanticFinding> = {}): SemanticFinding => ({
  file: 'src/a.ts', line: 3, column: 5, endLine: 3, code: 2554, message: 'Expected 2 arguments, but got 1.', symbol: 'f', path: 'f', site: site({}), ...over,
});

describe('mergeFindings', () => {
  it('names both engines when the type-check confirms a structural break on the same line', () => {
    const [f, ...rest] = mergeFindings([change({ rules: ['param-added'] })], [site({})], [sem({ column: 7 })]);
    expect(rest).toEqual([]);
    expect(f).toMatchObject({
      severity: 'breaking', engines: ['structural', 'semantic'], line: 3, column: 7, path: 'f',
      semantic: { code: 2554 }, structural: { change: 'changed', rules: ['param-added'], reasons: ['parameter added'] },
    });
  });

  it('keeps unconfirmed structural findings and unexplained semantic findings as separate single-engine entries', () => {
    const out = mergeFindings(
      [change({ name: 'g' }), change({ name: 'old', deprecated: 'use g', breaking: false })],
      [site({ symbol: 'g', line: 10 }), site({ symbol: 'old', line: 12 })],
      [sem({ file: 'src/b.ts', line: 1, symbol: 'h', path: 'H.member', code: 2339 })],
    );
    expect(out.map((f) => [f.file, f.line, f.engines.join('+'), f.severity])).toEqual([
      ['src/a.ts', 10, 'structural', 'breaking'],
      ['src/a.ts', 12, 'structural', 'deprecated'],
      ['src/b.ts', 1, 'semantic', 'breaking'],
    ]);
    expect(out[1]?.structural?.deprecated).toBe('use g');
  });

  it('skips additions and compatible changes, and does not duplicate a structural finding per entry', () => {
    const out = mergeFindings(
      [change({ name: 'added', change: 'added', breaking: false }), change({ name: 'ok', breaking: false }), change({})],
      [site({ symbol: 'added' }), site({ symbol: 'ok' }), site({}), site({})],
      [],
    );
    expect(out).toHaveLength(1);
  });

  it('attaches every diagnostic on a line to the same structural evidence', () => {
    const out = mergeFindings([change({})], [site({})], [sem({ code: 2345 }), sem({ code: 2322, column: 9 })]);
    expect(out.map((f) => f.semantic?.code)).toEqual([2345, 2322]);
    expect(out.every((f) => f.structural?.reasons[0] === 'parameter added')).toBe(true);
  });
});

describe('report with findings', () => {
  it('counts confirmed findings and renders provenance in markdown', () => {
    const report = buildReport([change({})], [site({})], {
      pkg: 'lib', scanned: true, upgrade: { findings: [sem({})], filesChecked: 2, unrelated: 1 },
    });
    expect(report.summary).toMatchObject({ findings: 1, confirmed: 1 });
    expect(report.semantic).toEqual({ filesChecked: 2, unrelated: 1 });
    const md = renderMarkdown(report);
    expect(md).toContain('### Findings (1 confirmed by the type-check)');
    expect(md).toContain('_(type-check + API diff)_');
    expect(md).toContain('TS2554: Expected 2 arguments, but got 1.');
  });

  it('has an empty finding list and no semantic run for a report without a project', () => {
    const report = buildReport([change({})], [], { scanned: false });
    expect(report.findings).toEqual([]);
    expect(report.semantic).toBeNull();
  });
});

describe('analysis of a project that never installed the package', () => {
  const OLD = 'export interface Schema { errors: string[]; parse(v: string): number }\nexport declare function make(): Schema;\nexport declare function keep(): void;\n';
  const NEW = 'export interface Schema { issues: string[]; parse(v: string): number }\nexport declare function make(): Schema;\nexport declare function keep(): void;\n';

  it('proves a member break by compiling against the new version', async () => {
    const root = tmpDir('br-findings-');
    writeTree(root, {
      'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', noEmit: true }, include: ['src'] }),
      'src/a.ts': "import { make, keep } from 'shapes';\nkeep();\nexport const n = make().errors.length;\n",
    });
    const out: string[] = [];
    const code = await main(['old', 'new', '--project', root, '--format', 'json', '--fail-on-breaking'], {
      log: (m) => out.push(m), warn: () => undefined,
      resolver: mapResolver({ old: pkgDir('shapes', '1.0.0', OLD), new: pkgDir('shapes', '2.0.0', NEW) }),
    });
    const report = JSON.parse(out.join('\n')) as { summary: { confirmed: number }; findings: { engines: string[]; file: string; line: number; semantic?: { code: number } }[] };
    expect(report.summary.confirmed).toBe(1);
    expect(report.findings).toEqual([expect.objectContaining({ file: 'src/a.ts', line: 3, engines: ['structural', 'semantic'], semantic: { code: 2339, message: expect.stringContaining('errors') as string } })]);
    expect(code).toBe(1);
  });
});
