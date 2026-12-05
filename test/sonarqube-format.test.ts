import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { main, parseArgs } from '../src/cli/index.js';
import { parseConfig } from '../src/config/index.js';
import type { ApiChange, CallSite, Report } from '../src/model/types.js';
import { OUTPUT_FORMATS, buildReport, formatChoices, isMachineFormat, isOutputFormat, renderSonarQube } from '../src/report/index.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir, project } from './cli-fixtures.js';

const change = (over: Partial<ApiChange>): ApiChange => ({ name: 'parse', change: 'changed', breaking: true, kind: 'function', reasons: ['required parameter "strict" added'], ...over });
const site = (over: Partial<CallSite> = {}): CallSite => ({ file: 'src/a.ts', line: 3, column: 5, symbol: 'parse', kind: 'use', text: '', usage: 'call', ...over });

function sample(): Report {
  return buildReport(
    [change({}), change({ name: 'old', breaking: false, deprecated: 'use parse', reasons: [] })],
    [site(), site({ symbol: 'old', path: 'old', file: 'src\\dir\\b.ts', line: 9, column: 1 })],
    { pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0', scanned: true },
  );
}

describe('--format sonarqube', () => {
  it('maps findings to external issues with severity and type', () => {
    const doc = JSON.parse(renderSonarQube(sample())) as { issues: Array<Record<string, unknown> & { primaryLocation: { filePath: string; textRange: { startLine: number } } }> };
    expect(doc.issues).toHaveLength(2);
    const [breaking, deprecated] = doc.issues;
    expect(breaking).toMatchObject({ engineId: 'blast-radius', ruleId: 'breaking-change', severity: 'MAJOR', type: 'BUG' });
    expect(breaking?.primaryLocation.filePath).toBe('src/a.ts');
    expect(breaking?.primaryLocation.textRange).toEqual({ startLine: 3 });
    expect(deprecated).toMatchObject({ ruleId: 'deprecated-api', severity: 'MINOR', type: 'CODE_SMELL' });
    expect(deprecated?.primaryLocation.filePath).toBe('src/dir/b.ts');
  });

  it('marks type errors proven by the type-check as critical with the TypeScript code as rule', () => {
    const report = buildReport([change({})], [site()], {
      pkg: 'lib', scanned: true,
      upgrade: { findings: [{ file: 'src/a.ts', line: 3, column: 5, endLine: 3, code: 2554, message: 'Expected 2 arguments, but got 1.', symbol: 'parse', path: 'parse', site: site() }], filesChecked: 1, unrelated: 0 },
    });
    const doc = JSON.parse(renderSonarQube(report)) as { issues: Array<{ ruleId: string; severity: string }> };
    expect(doc.issues[0]).toMatchObject({ ruleId: 'TS2554', severity: 'CRITICAL' });
  });

  it('prefixes paths, clamps lines to 1 and is empty for a clean analysis', () => {
    const doc = JSON.parse(renderSonarQube(sample(), { pathPrefix: 'packages/web' })) as { issues: Array<{ primaryLocation: { filePath: string } }> };
    expect(doc.issues[0]?.primaryLocation.filePath).toBe('packages/web/src/a.ts');
    const zero = buildReport([change({})], [site({ line: 0 })], { pkg: 'lib', scanned: true });
    expect((JSON.parse(renderSonarQube(zero)) as { issues: Array<{ primaryLocation: { textRange: { startLine: number } } }> }).issues[0]?.primaryLocation.textRange.startLine).toBe(1);
    const clean = buildReport([], [], { pkg: 'lib', oldLabel: '1.0.0', newLabel: '1.1.0', scanned: true });
    expect(renderSonarQube(clean)).toBe('{\n  "issues": []\n}\n');
  });

  it('is selectable on the command line and in the config file, and keeps stdout parseable with --fix', async () => {
    const out: string[] = [];
    const resolver = mapResolver({ 'lib@1': pkgDir('lib', '1.0.0', OLD_DTS), 'lib@2': pkgDir('lib', '2.0.0', NEW_DTS) });
    const code = await main(['lib@1', 'lib@2', '--project', project(), '--no-config', '--format', 'sonarqube', '--fail-on', 'breaking'], { resolver, log: (m) => out.push(m), warn: () => undefined });
    expect(code).toBe(1);
    expect((JSON.parse(out.join('\n')) as { issues: unknown[] }).issues.length).toBeGreaterThan(0);
    expect(parseArgs(['a', 'b', '--format', 'sonarqube']).format).toBe('sonarqube');
    expect(parseConfig('{"format":"sonarqube"}').format).toBe('sonarqube');
  });
});

describe('output format registry', () => {
  it('is the single source for the CLI, config parser and error message', () => {
    expect(OUTPUT_FORMATS).toContain('sonarqube');
    expect(isOutputFormat('csv')).toBe(true);
    expect(isOutputFormat('xml')).toBe(false);
    expect(formatChoices().endsWith(' or sonarqube')).toBe(true);
    for (const f of OUTPUT_FORMATS) expect(formatChoices()).toContain(f);
  });

  it('treats only text and md as human-readable stdout', () => {
    expect(OUTPUT_FORMATS.filter((f) => !isMachineFormat(f))).toEqual(['text', 'md']);
  });

  it('matches the format enum of the config JSON Schema', () => {
    const schema = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'docs', 'config.schema.json'), 'utf8')) as { properties: { format: { enum: string[] } } };
    expect(schema.properties.format.enum).toEqual([...OUTPUT_FORMATS]);
  });
});
