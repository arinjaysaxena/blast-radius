import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/index.js';
import type { Finding, Report } from '../src/model/types.js';
import { exceedsThreshold } from '../src/report/index.js';
import { applySuppressions, covers, parseDirectives } from '../src/suppress/index.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir } from './cli-fixtures.js';
import { tmpDir, writeTree } from './helpers.js';

const finding = (file: string, line: number, path: string): Finding => ({
  id: `${file}:${line}:${path}`, severity: 'breaking', symbol: path.split('.')[0] ?? path, path, file, line, column: 1, engines: ['structural'],
});

function report(findings: Finding[]): Report {
  return {
    schemaVersion: 1, package: 'lib', from: '1.0.0', to: '2.0.0', scanned: true,
    summary: { total: 1, breaking: 1, added: 0, removed: 1, renamed: 0, changed: 0, impactedSymbols: 1, callSites: findings.length, findings: findings.length, confirmed: 0 },
    changes: [], impacted: [], untouched: [], findings, semantic: null,
  };
}

describe('parseDirectives', () => {
  it('reads the three directive kinds with line numbers', () => {
    const src = ['a();', '// blast-radius-ignore-next-line', 'b(); // blast-radius-ignore-line', '/* blast-radius-ignore-file */'].join('\n');
    expect(parseDirectives(src)).toEqual([
      { kind: 'next-line', line: 2, symbols: [] },
      { kind: 'line', line: 3, symbols: [] },
      { kind: 'file', line: 4, symbols: [] },
    ]);
  });

  it('splits symbol globs from the reason', () => {
    const [d] = parseDirectives('// blast-radius-ignore-next-line z.nativeEnum, ZodError.* -- migrated in #412\n');
    expect(d).toEqual({ kind: 'next-line', line: 1, symbols: ['z.nativeEnum', 'ZodError.*'], reason: 'migrated in #412' });
    const [only] = parseDirectives('// blast-radius-ignore-line -- generated code\n');
    expect(only).toEqual({ kind: 'line', line: 1, symbols: [], reason: 'generated code' });
  });

  it('stops a block comment at its end and handles CRLF', () => {
    const ds = parseDirectives('/* blast-radius-ignore-line parse */ run();\r\nx();\r\n// blast-radius-ignore-next-line\r\ny();');
    expect(ds[0]?.symbols).toEqual(['parse']);
    expect(ds[1]).toMatchObject({ kind: 'next-line', line: 3 });
  });

  it('ignores text that is not a comment directive or has a longer name', () => {
    expect(parseDirectives("const s = 'blast-radius-ignore-line';\n// blast-radius-ignored-things\n// blast-radius-ignore\n")).toEqual([]);
  });
});

describe('covers', () => {
  const f = finding('a.ts', 5, 'ZodError.errors');
  it('matches by line position', () => {
    expect(covers({ kind: 'line', line: 5, symbols: [] }, f)).toBe(true);
    expect(covers({ kind: 'line', line: 4, symbols: [] }, f)).toBe(false);
    expect(covers({ kind: 'next-line', line: 4, symbols: [] }, f)).toBe(true);
    expect(covers({ kind: 'next-line', line: 5, symbols: [] }, f)).toBe(false);
    expect(covers({ kind: 'file', line: 99, symbols: [] }, f)).toBe(true);
  });
  it('narrows by symbol glob', () => {
    expect(covers({ kind: 'file', line: 1, symbols: ['ZodError.*'] }, f)).toBe(true);
    expect(covers({ kind: 'file', line: 1, symbols: ['z.string', 'ZodError.errors'] }, f)).toBe(true);
    expect(covers({ kind: 'file', line: 1, symbols: ['ZodError.issues'] }, f)).toBe(false);
  });
});

describe('applySuppressions', () => {
  const sources: Record<string, string> = {
    'a.ts': "parse('x');\n// blast-radius-ignore-next-line\ngone();\nparse('y');\n",
    'gen.ts': '/* blast-radius-ignore-file */\nparse();\ngone();\n',
    'plain.ts': 'parse();\n',
  };
  const read = (file: string): string | undefined => sources[file];

  it('removes covered findings, counts them and recomputes the summary', () => {
    const r = report([finding('a.ts', 1, 'parse'), finding('a.ts', 3, 'gone'), finding('a.ts', 4, 'parse'), finding('gen.ts', 2, 'parse'), finding('plain.ts', 1, 'parse'), finding('missing.ts', 1, 'parse')]);
    const out = applySuppressions(r, read);
    expect(out.suppressed).toBe(2);
    expect(out.report.findings.map((f) => f.id)).toEqual(['a.ts:1:parse', 'a.ts:4:parse', 'plain.ts:1:parse', 'missing.ts:1:parse']);
    expect(out.report.summary.findings).toBe(4);
    expect(out.report.ignored).toBe(2);
  });

  it('adds to a count already recorded by config rules and returns the same report when nothing matches', () => {
    const base = { ...report([finding('gen.ts', 2, 'parse')]), ignored: 3 };
    expect(applySuppressions(base, read).report.ignored).toBe(4);
    const untouched = report([finding('plain.ts', 1, 'parse')]);
    expect(applySuppressions(untouched, read).report).toBe(untouched);
  });

  it('reads each file once and lets --fail-on judge what is left', () => {
    let reads = 0;
    const r = report([finding('gen.ts', 2, 'parse'), finding('gen.ts', 3, 'gone')]);
    const out = applySuppressions(r, (f) => { reads++; return read(f); });
    expect(reads).toBe(1);
    expect(out.report.findings).toEqual([]);
    expect(exceedsThreshold(out.report, 'breaking')).toBe(false);
  });
});

describe('inline suppressions on the command line', () => {
  it('drops the commented finding from the report and the exit code', async () => {
    const proj = tmpDir('br-supp-');
    writeTree(proj, {
      'src/a.ts': "import { parse, gone } from 'lib';\nparse('x');\n// blast-radius-ignore-next-line gone -- removed in the next release\ngone();\n",
    });
    const resolver = mapResolver({ 'lib@1': pkgDir('lib', '1.0.0', OLD_DTS), 'lib@2': pkgDir('lib', '2.0.0', NEW_DTS) });
    const run = async (extra: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await main(['lib@1', 'lib@2', '--project', proj, '--no-config', '--format', 'json', ...extra], { resolver, log: (m) => out.push(m), warn: (m) => err.push(m), cwd: tmpDir('br-cwd-') });
      return { code, report: JSON.parse(out.join('\n')) as Report, err: err.join('\n') };
    };
    const { code, report: r, err } = await run(['--fail-on', 'breaking']);
    // The import specifier on line 1 is a separate finding that the comment does not cover.
    expect(r.findings.filter((f) => f.path === 'gone').map((f) => f.line)).toEqual([1]);
    expect(r.ignored).toBeGreaterThan(0);
    expect(err).toMatch(/matched ignore rules or inline comments/);
    expect(code).toBe(r.findings.some((f) => f.severity === 'breaking') ? 1 : 0);

    writeTree(proj, { 'src/a.ts': "import { parse, gone } from 'lib';\nparse('x');\ngone();\n" });
    const plain = await run([]);
    expect(plain.report.findings.filter((f) => f.path === 'gone').map((f) => f.line)).toEqual([1, 3]);
    expect(plain.report.ignored).toBeUndefined();
  });
});
