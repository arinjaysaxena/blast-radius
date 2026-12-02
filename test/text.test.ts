import { describe, expect, it } from 'vitest';
import { main, useColor } from '../src/cli/index.js';
import type { ApiChange, CallSite, Finding, Report } from '../src/model/types.js';
import { buildReport, codeFrame, exceedsThreshold, renderText } from '../src/report/index.js';
import type { SemanticFinding } from '../src/upgrade/index.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir, project } from './cli-fixtures.js';

const change = (over: Partial<ApiChange>): ApiChange => ({ name: 'parse', change: 'changed', breaking: true, kind: 'function', reasons: ['required parameter "strict" added'], ...over });
const site = (over: Partial<CallSite> = {}): CallSite => ({ file: 'src/a.ts', line: 3, column: 3, symbol: 'parse', kind: 'use', text: '', usage: 'call', ...over });
const sem: SemanticFinding = {
  file: 'src/a.ts', line: 3, column: 3, endLine: 3, code: 2554, message: 'Expected 2 arguments, but got 1.', symbol: 'parse', path: 'parse', site: site(),
};
const SOURCE = ['import { parse } from "lib";', 'const v = 1;', '\tparse("x");', 'export {};'].join('\n');
const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[\\d+m`, 'g');
const strip = (s: string): string => s.replace(ANSI, '');

describe('codeFrame', () => {
  it('numbers the context lines, marks the finding line and underlines the symbol', () => {
    expect(codeFrame(SOURCE, { line: 3, column: 2, path: 'parse' })).toEqual([
      '    1 │ import { parse } from "lib";',
      '    2 │ const v = 1;',
      '  > 3 │   parse("x");',
      '      │   ^^^^^',
    ]);
  });

  it('uses the last path segment for the caret length, one caret when it does not match, and nothing past the end of the file', () => {
    const src = 'a.b.c(1);';
    expect(codeFrame(src, { line: 1, column: 5, path: 'a.b.c' }).at(-1)).toBe('      │     ^');
    expect(codeFrame('x.method();', { line: 1, column: 3, path: 'X.method' }).at(-1)).toBe('      │   ^^^^^^');
    expect(codeFrame(src, { line: 9, column: 1, path: 'a' })).toEqual([]);
  });

  it('pads the gutter for multi-digit line numbers', () => {
    const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n');
    expect(codeFrame(lines, { line: 10, column: 1, path: 'line' }, undefined, 1)).toEqual(['     9 │ line 9', '  > 10 │ line 10', '       │ ^^^^']);
  });
});

describe('deprecation line', () => {
  it('is printed once when the structural reason already says it', () => {
    const r = buildReport([change({ name: 'old', breaking: false, deprecated: 'use parse', reasons: ['deprecated: use parse'] })], [site({ symbol: 'old', path: 'old' })], { pkg: 'lib', scanned: true });
    const out = renderText(r, { source: () => SOURCE });
    expect(out.split('\n').filter((l) => l.trim() === 'deprecated: use parse')).toHaveLength(1);
  });
});

describe('renderText', () => {
  const report = (): Report => buildReport([change({}), change({ name: 'old', breaking: false, deprecated: 'use parse', reasons: [] })],
    [site(), site({ symbol: 'old', line: 2, column: 1, path: 'old' })], { pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0', scanned: true, upgrade: { findings: [sem], filesChecked: 1, unrelated: 0 } });

  it('prints a summary, severity headlines, reasons and code frames, with no colour codes by default', () => {
    const out = renderText(report(), { source: () => SOURCE });
    expect(out).not.toContain(ESC);
    expect(out).toContain('lib 1.0.0 → 2.0.0   2 API changes · 1 breaking · 2 affected call sites');
    expect(out).toContain('✖ src/a.ts:3:3  parse  BREAKING  type error TS2554');
    expect(out).toContain('    Expected 2 arguments, but got 1.');
    expect(out).toContain('    required parameter "strict" added');
    expect(out).toContain('⚠ src/a.ts:2:1  old  DEPRECATED');
    expect(out).toContain('    deprecated: use parse');
    expect(out).toContain('  > 3 │   parse("x");');
    expect(out.trimEnd().split('\n').at(-1)).toBe('2 findings, 1 confirmed by the type-check.');
  });

  it('colours output only on request and strips back to identical text', () => {
    const plain = renderText(report(), { source: () => SOURCE });
    const coloured = renderText(report(), { source: () => SOURCE, color: true });
    expect(coloured).toContain(`${ESC}[31m`);
    expect(strip(coloured)).toBe(plain);
  });

  it('omits frames when the source is unavailable and truncates long finding lists', () => {
    const out = renderText(report(), { source: () => undefined, maxFindings: 1 });
    expect(out).not.toContain('│');
    expect(out).toContain('… and 1 more finding');
  });

  it('reports a clean project, an empty diff and unscanned runs', () => {
    expect(renderText(buildReport([change({})], [], { pkg: 'lib', scanned: true }))).toContain('None of your code is affected');
    expect(renderText(buildReport([], [], { pkg: 'lib', scanned: false }))).toContain('No public API changes detected.');
    const unscanned = renderText(buildReport([change({})], [], { pkg: 'lib', scanned: false }));
    expect(unscanned).toContain('✖ parse  BREAKING  required parameter "strict" added');
    expect(unscanned).toContain('Pass --project <dir>');
  });
});

describe('exceedsThreshold', () => {
  const clean = buildReport([change({ breaking: false, kind: 'function', reasons: [] })], [], { scanned: false });
  const deprecated = buildReport([change({ breaking: false, deprecated: 'x', reasons: [] })], [], { scanned: false });
  const broken = buildReport([change({})], [], { scanned: false });
  it.each([
    ['none', broken, false],
    ['breaking', broken, true],
    ['breaking', deprecated, false],
    ['deprecated', deprecated, true],
    ['deprecated', broken, true],
    ['deprecated', clean, false],
  ] as const)('--fail-on %s', (level, rep, expected) => {
    expect(exceedsThreshold(rep, level)).toBe(expected);
  });
});

describe('useColor', () => {
  it('honours explicit modes, NO_COLOR, FORCE_COLOR and the terminal check', () => {
    expect(useColor('always', false, {})).toBe(true);
    expect(useColor('never', true, {})).toBe(false);
    expect(useColor('auto', true, { NO_COLOR: '1' })).toBe(false);
    expect(useColor('auto', false, { FORCE_COLOR: '1' })).toBe(true);
    expect(useColor('auto', true, { TERM: 'dumb' })).toBe(false);
    expect(useColor('auto', true, {})).toBe(true);
    expect(useColor('auto', false, {})).toBe(false);
  });
});

describe('cli text output', () => {
  const run = async (args: string[], isTTY = false): Promise<{ code: number; out: string }> => {
    const out: string[] = [];
    const resolver = mapResolver({ old: pkgDir('lib', '1.0.0', OLD_DTS), new: pkgDir('lib', '2.0.0', NEW_DTS) });
    const code = await main(['old', 'new', '--project', project(), ...args], { log: (m) => out.push(m), warn: () => undefined, resolver, isTTY, env: {} });
    return { code, out: out.join('\n') };
  };

  it('is the default format, shows code frames from the project and respects --fail-on', async () => {
    const r = await run(['--fail-on', 'breaking']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/✖ src\/a\.ts:2:1\s+parse\s+BREAKING/);
    expect(r.out).toContain("> 2 │ parse('x');");
    expect(r.out).not.toContain(ESC);
    expect((await run(['--fail-on', 'none'])).code).toBe(0);
  });

  it('colours when attached to a terminal unless --no-color is given', async () => {
    expect((await run([], true)).out).toContain(`${ESC}[`);
    expect((await run(['--no-color'], true)).out).not.toContain(ESC);
  });
});

describe('rename details', () => {
  it('states the new name once when the reason already names it', () => {
    const finding: Finding = {
      id: 'a.ts:1:1:old', severity: 'breaking', symbol: 'old', path: 'old', file: 'a.ts', line: 1, column: 1, engines: ['structural'],
      structural: { change: 'renamed', reasons: ['renamed to "fresh" (confidence 0.9)'], renamedTo: 'fresh', confidence: 0.9 },
    };
    const report = buildReport([], [], { pkg: 'p', scanned: true });
    const text = renderText({ ...report, summary: { ...report.summary, total: 1, findings: 1 }, findings: [finding] }, { color: false });
    expect(text.match(/renamed to/g)).toHaveLength(1);
  });
});
