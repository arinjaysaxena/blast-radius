import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/index.js';
import { buildReport, escapeHtml, renderHtml } from '../src/report/index.js';
import type { ApiChange, CallSite } from '../src/model/types.js';
import { tmpDir, writeTree } from './helpers.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir, project } from './cli-fixtures.js';

const change = (over: Partial<ApiChange>): ApiChange => ({ name: 'f', change: 'changed', breaking: true, kind: 'function', reasons: ['bad'], ...over });
const site = (over: Partial<CallSite> = {}): CallSite => ({ file: 'src/a.ts', line: 2, column: 1, symbol: 'f', kind: 'use', text: 'f()', ...over });

describe('escapeHtml', () => {
  it('escapes markup characters', () => {
    expect(escapeHtml(`<a href="x">&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  });
});

describe('renderHtml', () => {
  it('renders a standalone document with a sortable change table', () => {
    const report = buildReport([change({ name: 'parse' }), change({ name: 'extra', change: 'added', breaking: false, reasons: [] })], [], { pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0' });
    const html = renderHtml(report);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<title>blast-radius: lib 1.0.0 → 2.0.0</title>');
    expect(html).toContain('<th data-sort>Symbol</th>');
    expect(html).toContain('<td><code>parse</code></td><td>changed</td><td class="bad">breaking</td><td>bad</td>');
    expect(html).toContain('new export');
    expect(html).not.toMatch(/https?:\/\//);
  });

  it('escapes hostile symbol names, reasons and source text', () => {
    const evil = '<script>alert(1)</script>';
    const report = buildReport([change({ name: 'f', reasons: [evil] })], [site({ text: evil })], { pkg: 'lib', scanned: true });
    const html = renderHtml(report, { source: () => `a\n${evil}\nc` });
    expect(html).not.toContain(evil);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    // Only the report's own sort script remains.
    expect(html.match(/<script>/g)).toHaveLength(1);
  });

  it('draws a code frame around each finding and clamps at file edges', () => {
    const report = buildReport([change({})], [site({ line: 1 })], { pkg: 'lib', scanned: true });
    const html = renderHtml(report, { source: () => 'f();\nnext();\nthird();\nfourth();\n', context: 1 });
    expect(html).toContain('<span class="hit">1 │ f();</span>');
    expect(html).toContain('<span>2 │ next();</span>');
    expect(html).not.toContain('third');
  });

  it('omits the frame when the source is unavailable and reports a clean scan', () => {
    const withFinding = renderHtml(buildReport([change({})], [site()], { pkg: 'lib', scanned: true }), { source: () => undefined });
    expect(withFinding).toContain('src/a.ts:2:1');
    expect(withFinding).not.toContain('<pre>');
    const clean = renderHtml(buildReport([change({})], [], { pkg: 'lib', scanned: true }));
    expect(clean).toContain('None of your call sites use a changed API.');
    expect(renderHtml(buildReport([], [], { pkg: 'lib' }))).toContain('No public API changes detected.');
  });
});

describe('--format html', () => {
  it('prints the HTML report with code frames from the project', async () => {
    const out: string[] = [];
    const resolver = mapResolver({ old: pkgDir('lib', '1.0.0', OLD_DTS), new: pkgDir('lib', '2.0.0', NEW_DTS) });
    const code = await main(['old', 'new', '--project', project(), '--format', 'html'], { log: (m) => out.push(m), warn: () => undefined, resolver });
    expect(code).toBe(0);
    const html = out.join('\n');
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('src/a.ts');
    expect(html).toContain("import { parse, gone } from &#39;lib&#39;;");
  });

  it('writes to --out', async () => {
    const dir = tmpDir('br-html-');
    writeTree(dir, {});
    const resolver = mapResolver({ old: pkgDir('lib', '1.0.0', OLD_DTS), new: pkgDir('lib', '2.0.0', NEW_DTS) });
    const logs: string[] = [];
    await main(['old', 'new', '--format', 'html', '--out', `${dir}/r.html`], { log: (m) => logs.push(m), warn: () => undefined, resolver });
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(`${dir}/r.html`, 'utf8')).toContain('<table>');
  });
});
