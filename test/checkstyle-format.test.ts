import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/index.js';
import type { ApiChange, CallSite, Report } from '../src/model/types.js';
import { buildReport, renderCheckstyle } from '../src/report/index.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir, project } from './cli-fixtures.js';

const change = (over: Partial<ApiChange>): ApiChange => ({ name: 'parse', change: 'changed', breaking: true, kind: 'function', reasons: ['required parameter "strict" added'], ...over });
const site = (over: Partial<CallSite> = {}): CallSite => ({ file: 'src/a.ts', line: 3, column: 5, symbol: 'parse', kind: 'use', text: '', usage: 'call', ...over });

function sample(): Report {
  return buildReport(
    [change({}), change({ name: 'old', breaking: false, deprecated: 'use <parse> & "go"', reasons: [] })],
    [site(), site({ line: 8, column: 2 }), site({ symbol: 'old', path: 'old', file: 'src\\dir\\b.ts', line: 9, column: 1 })],
    { pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0', scanned: true },
  );
}

describe('--format checkstyle', () => {
  it('groups findings by file with error and warning severities', () => {
    const xml = renderCheckstyle(sample());
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<checkstyle version="8.0">\n')).toBe(true);
    expect(xml).toContain('<file name="src/a.ts">');
    expect(xml).toContain('<file name="src/dir/b.ts">');
    expect((xml.match(/<file /g) ?? []).length).toBe(2);
    expect((xml.match(/severity="error"/g) ?? []).length).toBe(2);
    expect(xml).toMatch(/line="9" column="1" severity="warning"[^>]*source="blast-radius\.deprecated-api"/);
    expect(xml).toMatch(/line="3" column="5" severity="error"[^>]*source="blast-radius\.breaking-change"/);
  });

  it('prefixes paths with the project directory', () => {
    expect(renderCheckstyle(sample(), { pathPrefix: 'packages/web' })).toContain('<file name="packages/web/src/a.ts">');
  });

  it('escapes message text so the document stays well formed', () => {
    const xml = renderCheckstyle(sample());
    expect(xml).toContain('use &lt;parse&gt; &amp; &quot;go&quot;');
    expect(xml).not.toMatch(/<(?!\/?(checkstyle|file|error)[ >/]|\?xml)/);
  });

  it('labels type errors proven by the semantic engine with the TypeScript code', () => {
    const report = buildReport([change({})], [site()], {
      pkg: 'lib', scanned: true,
      upgrade: { findings: [{ file: 'src/a.ts', line: 3, column: 5, endLine: 3, code: 2554, message: 'Expected 2 arguments, but got 1.', symbol: 'parse', path: 'parse', site: site() }], filesChecked: 1, unrelated: 0 },
    });
    expect(renderCheckstyle(report)).toContain('source="blast-radius.TS2554"');
  });

  it('is an empty document for a clean analysis', () => {
    const clean = buildReport([], [], { pkg: 'lib', oldLabel: '1.0.0', newLabel: '1.1.0', scanned: true });
    expect(renderCheckstyle(clean)).toBe('<?xml version="1.0" encoding="UTF-8"?>\n<checkstyle version="8.0">\n</checkstyle>\n');
  });

  it('is selectable on the command line', async () => {
    const out: string[] = [];
    const resolver = mapResolver({ 'lib@1': pkgDir('lib', '1.0.0', OLD_DTS), 'lib@2': pkgDir('lib', '2.0.0', NEW_DTS) });
    const code = await main(['lib@1', 'lib@2', '--project', project(), '--format', 'checkstyle', '--fail-on', 'breaking'], {
      resolver, log: (m) => out.push(m), warn: () => undefined,
    });
    expect(code).toBe(1);
    expect(out.join('\n')).toContain('<checkstyle version="8.0">');
  });
});
