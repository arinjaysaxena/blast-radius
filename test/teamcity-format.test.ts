import { describe, expect, it } from 'vitest';
import { main, parseArgs } from '../src/cli/index.js';
import { parseConfig } from '../src/config/index.js';
import type { ApiChange, CallSite } from '../src/model/types.js';
import { buildReport, escapeTeamCity, renderTeamCity } from '../src/report/index.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir, project } from './cli-fixtures.js';

const change = (over: Partial<ApiChange>): ApiChange => ({ name: 'parse', change: 'changed', breaking: true, kind: 'function', reasons: ['required parameter "strict" added'], ...over });
const site = (over: Partial<CallSite> = {}): CallSite => ({ file: 'src/a.ts', line: 3, column: 5, symbol: 'parse', kind: 'use', text: '', usage: 'call', ...over });

const sample = () => buildReport(
  [change({}), change({ name: 'old', breaking: false, deprecated: 'use parse', reasons: [] })],
  [site(), site({ symbol: 'old', path: 'old', file: 'src\\dir\\b.ts', line: 9, column: 1 })],
  { pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0', scanned: true },
);

describe('escapeTeamCity', () => {
  it('escapes pipes, quotes, brackets and line breaks', () => {
    expect(escapeTeamCity("a|b'c[d]e\nf\rg")).toBe("a||b|'c|[d|]e|nf|rg");
  });

  it('escapes non-ASCII characters as UTF-16 units, astral ones as two', () => {
    expect(escapeTeamCity('→')).toBe('|0x2192');
    expect(escapeTeamCity('😀')).toBe('|0xd83d|0xde00');
    expect(escapeTeamCity('~')).toBe('~');
  });
});

describe('--format teamcity', () => {
  it('declares each rule once, then reports findings with severity, file and line', () => {
    const lines = renderTeamCity(sample()).trimEnd().split('\n');
    expect(lines.filter((l) => l.startsWith('##teamcity[inspectionType'))).toHaveLength(2);
    expect(lines).toContainEqual(expect.stringMatching(/^##teamcity\[inspection typeId='breaking-change' message='.*' file='src\/a\.ts' line='3' SEVERITY='ERROR'\]$/));
    expect(lines).toContainEqual(expect.stringMatching(/typeId='deprecated-api' .* file='src\/dir\/b\.ts' line='9' SEVERITY='WARNING'\]$/));
    expect(lines.at(-1)).toBe("##teamcity[buildStatisticValue key='blastRadiusBreaking' value='1']");
  });

  it('keeps every message on one line even when a reason contains line breaks or quotes', () => {
    const report = buildReport([change({ reasons: ["it's\nbroken"] })], [site()], { pkg: 'lib', scanned: true });
    const inspection = renderTeamCity(report).split('\n').find((l) => l.startsWith('##teamcity[inspection '));
    expect(inspection).toContain("it|'s|nbroken");
  });

  it('uses the TypeScript code as rule for proven errors and honours the path prefix', () => {
    const report = buildReport([change({})], [site()], {
      pkg: 'lib', scanned: true,
      upgrade: { findings: [{ file: 'src/a.ts', line: 3, column: 5, endLine: 3, code: 2554, message: 'Expected 2 arguments, but got 1.', symbol: 'parse', path: 'parse', site: site() }], filesChecked: 1, unrelated: 0 },
    });
    const out = renderTeamCity(report, { pathPrefix: 'packages/web' });
    expect(out).toContain("inspectionType id='TS2554'");
    expect(out).toContain("file='packages/web/src/a.ts'");
  });

  it('has no inspections for a clean analysis', () => {
    const out = renderTeamCity(buildReport([], [], { pkg: 'lib', oldLabel: '1.0.0', newLabel: '1.1.0', scanned: true }));
    expect(out).toBe("##teamcity[buildStatisticValue key='blastRadiusBreaking' value='0']\n");
  });

  it('is selectable on the command line and in the config file', async () => {
    const out: string[] = [];
    const resolver = mapResolver({ 'lib@1': pkgDir('lib', '1.0.0', OLD_DTS), 'lib@2': pkgDir('lib', '2.0.0', NEW_DTS) });
    const code = await main(['lib@1', 'lib@2', '--project', project(), '--no-config', '--format', 'teamcity', '--fail-on', 'breaking'], { resolver, log: (m) => out.push(m), warn: () => undefined });
    expect(code).toBe(1);
    expect(out.join('\n')).toContain('##teamcity[inspection ');
    expect(parseArgs(['a', 'b', '--format', 'teamcity']).format).toBe('teamcity');
    expect(parseConfig('{"format":"teamcity"}').format).toBe('teamcity');
  });
});
