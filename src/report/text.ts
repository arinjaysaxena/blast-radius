// Terminal renderer: findings grouped by severity with code frames, optional ANSI colour and a one-line summary.
import type { Finding, Report } from '../model/types.js';
import { noteSource, notedChanges } from './notes.js';
import { transitiveTitle, transitiveVia, transitiveView } from './transitive.js';

export interface TextOptions {
  /** Emit ANSI colour codes. */
  color?: boolean;
  /** Return the text of a project-relative file, or `undefined` when it cannot be read; frames are skipped then. */
  source?: (file: string) => string | undefined;
  /** Lines of context shown before the finding line. */
  context?: number;
  /** Maximum findings rendered before the rest are summarised. */
  maxFindings?: number;
}

type Paint = (style: 'red' | 'yellow' | 'green' | 'dim' | 'bold', s: string) => string;

const CODES = { red: 31, yellow: 33, green: 32, dim: 2, bold: 1 } as const;

function painter(color: boolean): Paint {
  if (!color) return (_style, s) => s;
  return (style, s) => `\u001B[${CODES[style]}m${s}\u001B[0m`;
}

const plural = (n: number, one: string, many = `${one}s`): string => (n === 1 ? one : many);

/** Expand tabs so that caret columns line up with what the terminal prints. */
function expandTabs(s: string): string {
  return s.replace(/\t/g, '  ');
}

/** Display column (0-based) of 1-based source column `column` after tab expansion. */
function displayColumn(line: string, column: number): number {
  return expandTabs(line.slice(0, Math.max(0, column - 1))).length;
}

/** Length of the squiggle: the last segment of the symbol path when it starts at the column, else one character. */
function caretLength(f: Pick<Finding, 'path' | 'column'>, line: string): number {
  const last = f.path.split('.').pop() ?? '';
  return last && line.startsWith(last, f.column - 1) ? last.length : 1;
}

/** A gutter-numbered excerpt with a caret line under the finding. */
export function codeFrame(source: string, f: Pick<Finding, 'line' | 'column' | 'path'>, paint: Paint = (_s, t) => t, context = 2): string[] {
  const lines = source.split(/\r?\n/);
  const target = lines[f.line - 1];
  if (target === undefined) return [];
  const first = Math.max(1, f.line - context);
  const width = String(f.line).length;
  const out: string[] = [];
  for (let n = first; n <= f.line; n++) {
    const text = expandTabs(lines[n - 1] ?? '');
    const marker = n === f.line ? '>' : ' ';
    out.push(`  ${marker} ${paint('dim', `${String(n).padStart(width)} │`)} ${text}`.trimEnd());
  }
  const pad = ' '.repeat(displayColumn(target, f.column));
  out.push(`    ${paint('dim', `${' '.repeat(width)} │`)} ${pad}${paint('red', '^'.repeat(caretLength(f, target)))}`);
  return out;
}

function headline(f: Finding, paint: Paint): string {
  const breaking = f.severity === 'breaking';
  const icon = breaking ? paint('red', '✖') : paint('yellow', '⚠');
  const tag = breaking ? paint('red', 'BREAKING') : paint('yellow', 'DEPRECATED');
  const loc = `${f.file}:${f.line}:${f.column}`;
  const typeError = f.semantic ? `  type error TS${f.semantic.code}` : '';
  return `${icon} ${paint('bold', loc)}  ${f.path}  ${tag}${typeError}`;
}

function details(f: Finding): string[] {
  const out: string[] = [];
  if (f.semantic) out.push(f.semantic.message.split('\n')[0] ?? '');
  const reason = f.structural?.reasons[0];
  if (reason) out.push(reason);
  const deprecation = f.structural?.deprecated ? `deprecated: ${f.structural.deprecated}` : undefined;
  if (deprecation && deprecation !== reason) out.push(deprecation);
  const renamedTo = f.structural?.renamedTo;
  if (renamedTo && !reason?.includes(renamedTo)) out.push(`renamed to ${renamedTo}`);
  return out.filter(Boolean);
}

/** Breaking changes in dependencies whose types the package exposes. */
function transitiveSection(report: Report, paint: Paint): string[] {
  const views = transitiveView(report);
  if (!views.length) return [];
  const out = [paint('bold', 'Breaking changes in dependencies exposed by its types')];
  for (const { impact, shown, hidden } of views) {
    out.push(`  ${paint('red', '✖')} ${transitiveTitle(impact)}`, `    ${paint('dim', transitiveVia(impact))}`);
    for (const c of shown) out.push(`    ${paint('red', '✖')} ${c.name}  ${paint('red', 'BREAKING')}  ${c.reasons[0] ?? c.change}`);
    if (hidden) out.push(`    … and ${hidden} more`);
  }
  return out;
}

export function renderText(report: Report, opts: TextOptions = {}): string {
  const paint = painter(opts.color ?? false);
  const s = report.summary;
  const max = opts.maxFindings ?? 50;
  const name = report.package ?? 'package';
  const out: string[] = [];
  const stats = [`${s.total} API ${plural(s.total, 'change')}`, `${s.breaking} breaking`];
  if (report.scanned) stats.push(`${s.callSites} affected ${plural(s.callSites, 'call site')}`);
  out.push(`${paint('bold', `${name} ${report.from} → ${report.to}`)}   ${stats.join(' · ')}`, '');

  const transitive = transitiveSection(report, paint);
  if (!s.total) {
    out.push(paint('green', 'No public API changes detected.'));
    if (transitive.length) out.push('', ...transitive);
    return `${out.join('\n')}\n`;
  }
  const shown = report.findings.slice(0, max);
  for (const f of shown) {
    out.push(headline(f, paint));
    for (const d of details(f)) out.push(`    ${d}`);
    const src = opts.source?.(f.file);
    if (src !== undefined) out.push(...codeFrame(src, f, paint, opts.context ?? 2));
    out.push('');
  }
  if (report.findings.length > shown.length) out.push(`… and ${report.findings.length - shown.length} more ${plural(report.findings.length - shown.length, 'finding')}`, '');

  if (report.scanned) {
    const accepted = report.baseline?.suppressed ?? 0;
    const ignored = report.ignored ?? 0;
    if (!report.findings.length && accepted + ignored > 0) out.push(paint('green', `No new findings: ${[accepted > 0 ? `${accepted} known ${plural(accepted, 'finding')} accepted by the baseline` : '', ignored > 0 ? `${ignored} ${plural(ignored, 'finding')} matched ignore rules or inline comments` : ''].filter(Boolean).join(', ')}.`));
    else if (!report.findings.length) out.push(paint('green', 'None of your code is affected by these changes.'));
    else out.push(`${report.findings.length} ${plural(report.findings.length, 'finding')}, ${s.confirmed} confirmed by the type-check${accepted > 0 ? `; ${accepted} known accepted by the baseline` : ''}${ignored > 0 ? `; ${ignored} ignored by rules or comments` : ''}.`);
  } else {
    const breaking = report.changes.filter((c) => c.breaking);
    for (const c of breaking.slice(0, max)) out.push(`${paint('red', '✖')} ${c.name}  ${paint('red', 'BREAKING')}  ${c.reasons[0] ?? c.change}`);
    if (breaking.length > max) out.push(`… and ${breaking.length - max} more`);
    out.push('', paint('dim', 'Pass --project <dir> to see which of your call sites are affected.'));
  }
  if (transitive.length) out.push('', ...transitive);
  const { shown: noted, hidden } = notedChanges(report);
  if (noted.length) {
    out.push('', paint('bold', 'Release notes that mention changed APIs'));
    for (const { change, notes } of noted) {
      out.push(`  ${change.name}`);
      for (const n of notes) out.push(`    ${paint('dim', `[${noteSource(n)}]`)} ${n.text}`);
    }
    if (hidden) out.push(`  … and ${hidden} more ${plural(hidden, 'change')} with notes`);
  }
  return `${out.join('\n')}\n`;
}
