import { describe, expect, it } from 'vitest';
import { main, parseArgs } from '../src/cli/index.js';
import { parseConfig } from '../src/config/index.js';
import type { ApiChange, CallSite, Report } from '../src/model/types.js';
import { buildReport, escapeAzure, renderAzure } from '../src/report/index.js';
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

describe('escapeAzure', () => {
  it('escapes the characters that end or split a command, percent first', () => {
    expect(escapeAzure('a%b;c]d\r\ne')).toBe('a%AZP25b%3Bc%5Dd%0D%0Ae');
    expect(escapeAzure('%0A')).toBe('%AZP250A');
  });
});

describe('--format azure', () => {
  it('emits an error for breaking and a warning for deprecated findings with file, line and column', () => {
    const lines = renderAzure(sample()).trimEnd().split('\n');
    expect(lines[0]).toMatch(/^##vso\[task\.logissue type=error;sourcepath=src\/a\.ts;linenumber=3;columnnumber=5;code=breaking-change;\]/);
    expect(lines[1]).toMatch(/^##vso\[task\.logissue type=warning;sourcepath=src\/dir\/b\.ts;linenumber=9;columnnumber=1;code=deprecated-api;\]/);
  });

  it('never lets a message break out of its command', () => {
    const report = buildReport([change({ name: 'x];y', reasons: ['bad\nline'] })], [site({ symbol: 'x];y' })], { pkg: 'lib', scanned: true });
    const issues = renderAzure(report).trimEnd().split('\n').filter((l) => l.startsWith('##vso[task.logissue'));
    expect(issues).toHaveLength(1);
    const issueLine = issues[0] ?? '';
    const message = issueLine.slice(issueLine.indexOf(']') + 1);
    expect(message).toContain('x%5D%3By');
    expect(message).toContain('bad%0Aline');
    expect(message).not.toMatch(/[\]\r\n]/);
  });

  it('uses the TypeScript code of a proven type error, prefixes paths and clamps positions', () => {
    const report = buildReport([change({})], [site({ line: 0, column: 0 })], {
      pkg: 'lib', scanned: true,
      upgrade: { findings: [{ file: 'src/a.ts', line: 3, column: 5, endLine: 3, code: 2554, message: 'Expected 2 arguments, but got 1.', symbol: 'parse', path: 'parse', site: site() }], filesChecked: 1, unrelated: 0 },
    });
    const out = renderAzure(report, { pathPrefix: 'packages/web' });
    expect(out).toContain('sourcepath=packages/web/src/a.ts;linenumber=3;columnnumber=5;code=TS2554;');
  });

  it('sets the breaking count as an output variable and ends with a summary line', () => {
    const lines = renderAzure(sample()).trimEnd().split('\n');
    expect(lines).toContain('##vso[task.setvariable variable=blastRadiusBreaking;isOutput=true]1');
    expect(lines.at(-1)).toMatch(/^lib 1\.0\.0 → 2\.0\.0: 2 findings/);
    const clean = renderAzure(buildReport([], [], { pkg: 'lib', oldLabel: '1.0.0', newLabel: '1.1.0', scanned: true }));
    expect(clean).toContain('blastRadiusBreaking;isOutput=true]0');
    expect(clean).not.toContain('task.logissue');
  });

  it('is selectable on the command line and in the config file', async () => {
    const out: string[] = [];
    const resolver = mapResolver({ 'lib@1': pkgDir('lib', '1.0.0', OLD_DTS), 'lib@2': pkgDir('lib', '2.0.0', NEW_DTS) });
    const code = await main(['lib@1', 'lib@2', '--project', project(), '--no-config', '--format', 'azure', '--fail-on', 'breaking'], { resolver, log: (m) => out.push(m), warn: () => undefined });
    expect(code).toBe(1);
    expect(out.join('\n')).toContain('##vso[task.logissue type=error;');
    expect(parseArgs(['a', 'b', '--format', 'azure']).format).toBe('azure');
    expect(parseConfig('{"format":"azure"}').format).toBe('azure');
  });
});
