import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/index.js';
import type { ApiChange, CallSite, Report } from '../src/model/types.js';
import { buildReport, renderJunit } from '../src/report/index.js';
import { escapeXml } from '../src/report/junit.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir, project } from './cli-fixtures.js';

const change = (over: Partial<ApiChange>): ApiChange => ({ name: 'parse', change: 'changed', breaking: true, kind: 'function', reasons: ['required parameter "strict" added'], ...over });
const site = (over: Partial<CallSite> = {}): CallSite => ({ file: 'src/a.ts', line: 3, column: 5, symbol: 'parse', kind: 'use', text: '', usage: 'call', ...over });

function sample(): Report {
  return buildReport(
    [change({}), change({ name: 'old', breaking: false, deprecated: 'use <parse> & "go"', reasons: [] })],
    [site(), site({ symbol: 'old', path: 'old', file: 'src\\dir\\b.ts', line: 9, column: 1 })],
    { pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0', scanned: true },
  );
}

describe('escapeXml', () => {
  it('escapes markup characters and removes control characters XML cannot hold', () => {
    expect(escapeXml(`<a href="x">&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;');
    expect(escapeXml('a\u0000b\u001Bc\td\ne')).toBe('abc\td\ne');
  });
});

describe('--format junit', () => {
  it('fails breaking findings, skips deprecations and counts both in the suite', () => {
    const xml = renderJunit(sample());
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<testsuites ')).toBe(true);
    expect(xml).toContain('<testsuite name="lib 1.0.0 → 2.0.0" tests="2" failures="1" errors="0" skipped="1" time="0">');
    expect(xml).toMatch(/<testcase classname="src\/a\.ts" name="parse \(line 3, column 5\)" time="0">\s*<failure message="[^"]+" type="breaking">/);
    expect(xml).toMatch(/<testcase classname="src\/dir\/b\.ts" name="old \(line 9, column 1\)" time="0">\s*<skipped message="[^"]*" type="deprecated"\/>/);
  });

  it('never lets report text break the document', () => {
    const xml = renderJunit(sample());
    expect(xml).toContain('use &lt;parse&gt; &amp; &quot;go&quot;');
    expect(xml).not.toMatch(/<(?!\/?(testsuites?|testcase|failure|skipped)[ >/]|\?xml)/);
  });

  it('labels type errors proven by the semantic engine with the TypeScript code', () => {
    const report = buildReport([change({})], [site()], {
      pkg: 'lib', scanned: true,
      upgrade: { findings: [{ file: 'src/a.ts', line: 3, column: 5, endLine: 3, code: 2554, message: 'Expected 2 arguments, but got 1.', symbol: 'parse', path: 'parse', site: site() }], filesChecked: 1, unrelated: 0 },
    });
    expect(renderJunit(report)).toContain('type="TS2554"');
  });

  it('fails dependencies whose breaking types leak through the package', () => {
    const report = buildReport([], [], {
      pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0', scanned: true,
      transitive: [{ dependency: 'dep', from: '1.0.0', to: '2.0.0', breaking: [change({ name: 'Opts' })] } as never],
    });
    const xml = renderJunit(report);
    expect(xml).toContain('<testcase classname="dependencies" name="dep 1.0.0 → 2.0.0" time="0">');
    expect(xml).toContain('failures="1"');
    expect(xml).toContain('changes 1 type that lib exposes: Opts');
  });

  it('reports a single passing case for a clean analysis', () => {
    const clean = buildReport([], [], { pkg: 'lib', oldLabel: '1.0.0', newLabel: '1.1.0', scanned: true });
    const xml = renderJunit(clean);
    expect(xml).toContain('tests="1" failures="0" errors="0" skipped="0"');
    expect(xml).toContain('<testcase classname="blast-radius" name="no findings" time="0"/>');
  });

  it('is selectable on the command line', async () => {
    const out: string[] = [];
    const resolver = mapResolver({ 'lib@1': pkgDir('lib', '1.0.0', OLD_DTS), 'lib@2': pkgDir('lib', '2.0.0', NEW_DTS) });
    const code = await main(['lib@1', 'lib@2', '--project', project(), '--format', 'junit', '--fail-on', 'breaking'], {
      resolver, log: (m) => out.push(m), warn: () => undefined,
    });
    expect(code).toBe(1);
    expect(out.join('\n')).toMatch(/^<testsuites name="blast-radius" tests="\d+" failures="[1-9]/m);
  });
});
