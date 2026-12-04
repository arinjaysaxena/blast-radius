import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/index.js';
import type { ApiChange, CallSite, Report } from '../src/model/types.js';
import { buildCodeQuality, buildReport, renderCodeQuality } from '../src/report/index.js';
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

describe('--format codequality', () => {
  it('maps breaking findings to critical and deprecations to minor with repository-relative paths', () => {
    const issues = buildCodeQuality(sample(), { pathPrefix: 'packages/app' });
    expect(issues).toHaveLength(2);
    const breaking = issues.find((i) => i.check_name === 'blast-radius/breaking-change');
    const deprecated = issues.find((i) => i.check_name === 'blast-radius/deprecated-api');
    expect(breaking).toMatchObject({ type: 'issue', severity: 'critical', location: { path: 'packages/app/src/a.ts', lines: { begin: 3 } } });
    expect(deprecated).toMatchObject({ severity: 'minor', location: { path: 'packages/app/src/dir/b.ts', lines: { begin: 9 } } });
    expect(breaking?.description.length).toBeGreaterThan(0);
  });

  it('gives every issue a unique, stable fingerprint', () => {
    const a = buildCodeQuality(sample());
    const b = buildCodeQuality(sample());
    expect(a.map((i) => i.fingerprint)).toEqual(b.map((i) => i.fingerprint));
    expect(new Set(a.map((i) => i.fingerprint)).size).toBe(a.length);
    for (const i of a) expect(i.fingerprint).toMatch(/^[0-9a-f]{32}$/);
  });

  it('changes the fingerprint when the finding moves to another line', () => {
    const moved = buildReport([change({})], [site({ line: 4 })], { pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0', scanned: true });
    const base = buildReport([change({})], [site()], { pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0', scanned: true });
    expect(buildCodeQuality(moved)[0]?.fingerprint).not.toBe(buildCodeQuality(base)[0]?.fingerprint);
  });

  it('renders an empty JSON array for a clean report', () => {
    const clean = buildReport([], [], { pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0', scanned: true });
    expect(JSON.parse(renderCodeQuality(clean))).toEqual([]);
  });

  it('is selectable on the command line and honours --fail-on', async () => {
    const out: string[] = [];
    const resolver = mapResolver({ 'lib@1': pkgDir('lib', '1.0.0', OLD_DTS), 'lib@2': pkgDir('lib', '2.0.0', NEW_DTS) });
    const code = await main(['lib@1', 'lib@2', '--project', project(), '--format', 'codequality', '--fail-on', 'breaking'], {
      resolver, log: (m) => out.push(m), warn: () => undefined,
    });
    expect(code).toBe(1);
    const parsed = JSON.parse(out.join('\n')) as { type: string; severity: string }[];
    expect(parsed.length).toBeGreaterThan(0);
    expect(parsed.every((i) => i.type === 'issue')).toBe(true);
  });
});
