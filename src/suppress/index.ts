// Inline suppressions: comments in the analysed project that silence findings on a line, the next line or a whole file.
//
//   // blast-radius-ignore-line                         findings on this line
//   // blast-radius-ignore-next-line                    findings on the following line
//   // blast-radius-ignore-next-line z.nativeEnum -- migrated in #412
//   /* blast-radius-ignore-file */                      every finding in the file
//
// Words after the directive, up to an optional `--` that starts a free-text reason, are symbol globs (the same syntax
// as `ignore.symbols` in the config) restricting the directive to matching member paths; without them it covers every
// finding at that location.
import type { Finding, Report } from '../model/types.js';
import { globToRegExp } from '../config/index.js';

export type DirectiveKind = 'line' | 'next-line' | 'file';

export interface Directive {
  kind: DirectiveKind;
  /** 1-based line of the comment. */
  line: number;
  /** Symbol globs the directive is limited to; empty means every finding. */
  symbols: string[];
  reason?: string;
}

const DIRECTIVE = /(?:\/\/|\/\*)\s*blast-radius-ignore(-next-line|-line|-file)\b([^\n]*)/;

/** Extract every suppression comment of a source file. */
export function parseDirectives(source: string): Directive[] {
  const out: Directive[] = [];
  const lines = source.split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = DIRECTIVE.exec(lines[i] ?? '');
    if (!m) continue;
    const kind = m[1] === '-next-line' ? 'next-line' : m[1] === '-line' ? 'line' : 'file';
    // A block comment ends the directive at `*/`.
    const rest = (m[2] ?? '').replace(/\*\/.*$/, '');
    const [globs = '', ...why] = rest.split(/\s--\s|^--\s/);
    const symbols = globs.split(/[\s,]+/).filter(Boolean);
    const reason = why.join(' -- ').trim();
    out.push({ kind, line: i + 1, symbols, ...(reason ? { reason } : {}) });
  }
  return out;
}

/** Whether a directive silences the finding. */
export function covers(d: Directive, f: Finding): boolean {
  const here = d.kind === 'file' || (d.kind === 'line' ? f.line === d.line : f.line === d.line + 1);
  if (!here) return false;
  return d.symbols.length === 0 || d.symbols.some((g) => globToRegExp(g, '.').test(f.path));
}

export interface SuppressResult {
  report: Report;
  /** Findings removed by inline comments. */
  suppressed: number;
}

/**
 * Drop the findings that an inline suppression comment covers. `readSource` returns the text of a file named by a
 * finding (relative to the project), or undefined when it cannot be read, in which case its findings stay. The count is
 * added to `report.ignored` and the finding counters are recomputed.
 */
export function applySuppressions(report: Report, readSource: (file: string) => string | undefined): SuppressResult {
  if (!report.findings.length) return { report, suppressed: 0 };
  const cache = new Map<string, Directive[]>();
  const directivesOf = (file: string): Directive[] => {
    let d = cache.get(file);
    if (!d) {
      const text = readSource(file);
      d = text !== undefined && text.includes('blast-radius-ignore') ? parseDirectives(text) : [];
      cache.set(file, d);
    }
    return d;
  };
  const kept = report.findings.filter((f) => !directivesOf(f.file).some((d) => covers(d, f)));
  const suppressed = report.findings.length - kept.length;
  if (suppressed === 0) return { report, suppressed };
  const next: Report = {
    ...report,
    summary: { ...report.summary, findings: kept.length, confirmed: kept.filter((f) => f.engines.includes('semantic')).length },
    findings: kept,
    ignored: (report.ignored ?? 0) + suppressed,
  };
  return { report: next, suppressed };
}
