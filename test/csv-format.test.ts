import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/index.js';
import type { ApiChange, CallSite, Report } from '../src/model/types.js';
import { buildReport, renderCsv } from '../src/report/index.js';
import { CSV_COLUMNS, csvCell } from '../src/report/csv.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir, project } from './cli-fixtures.js';

const change = (over: Partial<ApiChange>): ApiChange => ({ name: 'parse', change: 'changed', breaking: true, kind: 'function', reasons: ['required parameter "strict" added'], ...over });
const site = (over: Partial<CallSite> = {}): CallSite => ({ file: 'src/a.ts', line: 3, column: 5, symbol: 'parse', kind: 'use', text: '', usage: 'call', ...over });

function sample(): Report {
  return buildReport(
    [change({}), change({ name: 'old', breaking: false, deprecated: 'use parse, "now"', reasons: [] })],
    [site(), site({ symbol: 'old', path: 'old', file: 'src\\dir\\b.ts', line: 9, column: 1 })],
    { pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0', scanned: true },
  );
}

/** Minimal RFC 4180 reader so the tests check what a spreadsheet would see, not the writer's own escaping. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
    else cell += c;
  }
  return rows;
}

describe('csvCell', () => {
  it('quotes only when needed', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(42)).toBe('42');
  });

  it('neutralises spreadsheet formulas in text but leaves negative numbers alone', () => {
    for (const evil of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tx', '\rx']) expect(csvCell(evil).replace(/^"/, '')).toMatch(/^'/);
    expect(csvCell(-1)).toBe('-1');
  });
});

describe('--format csv', () => {
  it('writes a header and one row per finding with forward-slash paths', () => {
    const rows = parseCsv(renderCsv(sample()));
    expect(rows[0]).toEqual([...CSV_COLUMNS]);
    expect(rows).toHaveLength(3);
    const byPath = new Map(rows.slice(1).map((r) => [r[2], r] as const));
    expect(byPath.get('parse')?.slice(0, 6)).toEqual(['breaking', 'parse', 'parse', 'src/a.ts', '3', '5']);
    expect(byPath.get('old')?.slice(0, 6)).toEqual(['deprecated', 'old', 'old', 'src/dir/b.ts', '9', '1']);
    expect(rows.every((r) => r.length === CSV_COLUMNS.length)).toBe(true);
  });

  it('round-trips messages with commas and quotes, and uses CRLF endings', () => {
    const text = renderCsv(sample());
    expect(text.endsWith('\r\n')).toBe(true);
    const row = parseCsv(text).find((r) => r[1] === 'old');
    expect(row?.[8]).toContain('use parse, "now"');
  });

  it('labels type errors proven by the semantic engine with the TypeScript code', () => {
    const report = buildReport([change({})], [site()], {
      pkg: 'lib', scanned: true,
      upgrade: { findings: [{ file: 'src/a.ts', line: 3, column: 5, endLine: 3, code: 2554, message: 'Expected 2 arguments, but got 1.', symbol: 'parse', path: 'parse', site: site() }], filesChecked: 1, unrelated: 0 },
    });
    const row = parseCsv(renderCsv(report))[1];
    expect(row?.[6]).toContain('semantic');
    expect(row?.[7]).toBe('TS2554');
  });

  it('adds a row for each dependency whose breaking types leak through the package', () => {
    const report = buildReport([], [], {
      pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0', scanned: true,
      transitive: [{ dependency: 'dep', from: '1.0.0', to: '2.0.0', breaking: [change({ name: 'Opts' })] } as never],
    });
    const row = parseCsv(renderCsv(report))[1];
    expect(row?.slice(0, 2)).toEqual(['breaking', 'dep']);
    expect(row?.[7]).toBe('transitive');
    expect(row?.[8]).toContain('Opts');
  });

  it('is only a header for a clean analysis', () => {
    const clean = buildReport([], [], { pkg: 'lib', oldLabel: '1.0.0', newLabel: '1.1.0', scanned: true });
    expect(parseCsv(renderCsv(clean))).toEqual([[...CSV_COLUMNS]]);
  });

  it('is selectable on the command line', async () => {
    const out: string[] = [];
    const resolver = mapResolver({ 'lib@1': pkgDir('lib', '1.0.0', OLD_DTS), 'lib@2': pkgDir('lib', '2.0.0', NEW_DTS) });
    const code = await main(['lib@1', 'lib@2', '--project', project(), '--format', 'csv', '--fail-on', 'breaking'], {
      resolver, log: (m) => out.push(m), warn: () => undefined,
    });
    expect(code).toBe(1);
    expect(out.join('\n').startsWith(CSV_COLUMNS.join(','))).toBe(true);
  });
});
