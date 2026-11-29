import { readFileSync } from 'node:fs';
import AjvModule from 'ajv-draft-04';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/index.js';
import type { ApiChange, CallSite, Report } from '../src/model/types.js';
import { buildReport, buildSarif, renderSarif } from '../src/report/index.js';
import type { SemanticFinding } from '../src/upgrade/index.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir, project } from './cli-fixtures.js';

const schema = JSON.parse(readFileSync(new URL('./fixtures/schemas/sarif-schema-2.1.0.json', import.meta.url), 'utf8')) as object;
// ajv-draft-04 is CommonJS; under NodeNext the constructor sits on `.default`.
interface Validator {
  (data: unknown): boolean;
  errors?: unknown;
}
type AjvCtor = new (opts: object) => { compile(schema: object): Validator };
const Ajv = ((AjvModule as unknown as { default?: AjvCtor }).default ?? AjvModule) as unknown as AjvCtor;
const validate = new Ajv({ strict: false, allErrors: true }).compile(schema);

const change = (over: Partial<ApiChange>): ApiChange => ({ name: 'parse', change: 'changed', breaking: true, kind: 'function', reasons: ['required parameter "strict" added'], ...over });
const site = (over: Partial<CallSite> = {}): CallSite => ({ file: 'src/a.ts', line: 3, column: 3, symbol: 'parse', kind: 'use', text: '', usage: 'call', ...over });
const sem: SemanticFinding = {
  file: 'src/a.ts', line: 3, column: 3, endLine: 3, code: 2554, message: 'Expected 2 arguments, but got 1.\n  more', symbol: 'parse', path: 'parse', site: site(),
};

function sample(): Report {
  return buildReport(
    [change({}), change({ name: 'old', breaking: false, deprecated: 'use parse', reasons: [] }), change({ name: 'Gone', reasons: ['removed'] })],
    [site(), site({ symbol: 'old', line: 2, column: 1, path: 'old' }), site({ symbol: 'Gone', file: 'src/dir with space/b.ts', line: 7, column: 9, path: 'Gone' })],
    { pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0', scanned: true, upgrade: { findings: [sem], filesChecked: 2, unrelated: 0 } },
  );
}

const errors = (doc: unknown): string => (validate(doc) ? '' : JSON.stringify(validate.errors, null, 1));

describe('SARIF output', () => {
  it('validates against the SARIF 2.1.0 schema', () => {
    expect(errors(buildSarif(sample()))).toBe('');
    expect(errors(buildSarif(buildReport([], [], { pkg: 'lib', scanned: true })))).toBe('');
    expect(errors(buildSarif(sample(), { uriPrefix: 'packages\\app', toolVersion: '1.0.0' }))).toBe('');
  });

  it('maps findings to rules, levels and one-based locations', () => {
    const doc = buildSarif(sample()) as { runs: { tool: { driver: { rules: { id: string }[] } }; results: Record<string, unknown>[] }[] };
    const run = doc.runs[0];
    if (!run) throw new Error('no run');
    expect(run.tool.driver.rules.map((r) => r.id)).toEqual(['BR001', 'BR002', 'BR003']);
    const byFile = run.results.map((r) => [r['ruleId'], r['level'], r['ruleIndex']]);
    expect(byFile).toEqual([
      ['BR003', 'warning', 2],
      ['BR002', 'error', 1],
      ['BR001', 'error', 0],
    ]);
  });

  it('only lists rules that fired and keeps ruleIndex pointing at the listed rule', () => {
    const report = buildReport([change({ name: 'old', breaking: false, deprecated: 'x', reasons: [] })], [site({ symbol: 'old', path: 'old' })], { pkg: 'lib', scanned: true });
    const run = (buildSarif(report) as { runs: { tool: { driver: { rules: { id: string }[] } }; results: { ruleId: string; ruleIndex: number }[] }[] }).runs[0];
    expect(run?.tool.driver.rules.map((r) => r.id)).toEqual(['BR003']);
    expect(run?.results[0]).toMatchObject({ ruleId: 'BR003', ruleIndex: 0 });
  });

  it('prefixes and percent-encodes paths with forward slashes whatever the platform separator', () => {
    const text = renderSarif(sample(), { uriPrefix: 'packages\\app/' });
    const uris = [...text.matchAll(/"uri": "([^"]+)"/g)].map((m) => m[1]);
    expect(uris).toContain('packages/app/src/a.ts');
    expect(uris).toContain('packages/app/src/dir%20with%20space/b.ts');
    expect(text).not.toContain('\\\\');
  });

  it('uses the first line of the compiler message and carries stable fingerprints', () => {
    const a = renderSarif(sample());
    expect(a).toContain('TS2554: Expected 2 arguments, but got 1.');
    expect(a).not.toContain('more');
    expect(renderSarif(sample())).toBe(a);
    const prints = [...a.matchAll(/"blastRadius\/v1": "([0-9a-f]+)"/g)].map((m) => m[1]);
    expect(new Set(prints).size).toBe(prints.length);
  });

  it('is available from the CLI as --format sarif with --sarif-prefix', async () => {
    const out: string[] = [];
    const resolver = mapResolver({ old: pkgDir('lib', '1.0.0', OLD_DTS), new: pkgDir('lib', '2.0.0', NEW_DTS) });
    const code = await main(['old', 'new', '--project', project(), '--format', 'sarif', '--sarif-prefix', 'web'], { log: (m) => out.push(m), warn: () => undefined, resolver });
    expect(code).toBe(0);
    const doc: unknown = JSON.parse(out.join('\n'));
    expect(errors(doc)).toBe('');
    expect(out.join('\n')).toContain('"uri": "web/src/a.ts"');
  });
});

describe('JSON report', () => {
  it('declares schemaVersion 1 first', () => {
    expect(sample().schemaVersion).toBe(1);
    expect(Object.keys(sample())[0]).toBe('schemaVersion');
  });
});
