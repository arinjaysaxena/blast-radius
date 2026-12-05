// CSV: one row per finding for spreadsheets and ad-hoc scripts (`--format csv`).
import type { Report } from '../model/types.js';
import { messageOf } from './sarif.js';

export const CSV_COLUMNS = ['severity', 'symbol', 'path', 'file', 'line', 'column', 'engines', 'rule', 'message'] as const;

/**
 * RFC 4180 quoting. Cells that a spreadsheet would evaluate as a formula (leading `=`, `+`, `-`, `@`, tab or
 * carriage return) get a leading apostrophe so a hostile symbol name or release note cannot run in the viewer's Excel.
 */
export function csvCell(value: string | number): string {
  let s = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

const forwardSlashes = (file: string): string => file.split(/[\\/]+/).filter((p) => p && p !== '.').join('/');

/** Header plus one row per finding, then one row per dependency whose breaking types leak through the package. CRLF line endings per RFC 4180. */
export function renderCsv(report: Report): string {
  const rows: (string | number)[][] = [[...CSV_COLUMNS]];
  for (const f of report.findings) {
    rows.push([
      f.severity, f.symbol, f.path, forwardSlashes(f.file), f.line, f.column, f.engines.join('+'),
      f.semantic ? `TS${f.semantic.code}` : (f.structural?.rules ?? []).join(' '),
      messageOf(f, report),
    ]);
  }
  for (const t of report.transitive ?? []) {
    if (t.breaking.length === 0) continue;
    rows.push(['breaking', t.dependency, '', '', '', '', 'structural', 'transitive', `${t.dependency} ${t.from} → ${t.to} changes ${t.breaking.map((c) => c.name).join(', ')}`]);
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
