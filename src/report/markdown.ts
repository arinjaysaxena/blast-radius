// Markdown renderer, suitable for a PR comment.
import type { ApiChange, Finding, ImpactedSymbol, Report } from '../model/types.js';
import { noteSource, notedChanges } from './notes.js';
import { transitiveTitle, transitiveVia, transitiveView } from './transitive.js';

const MAX_SITES = 10;
const MAX_FINDINGS = 25;

const code = (s: string): string => `\`${s.replace(/`/g, "'")}\``;
const label = (c: Pick<ApiChange | ImpactedSymbol, 'breaking'>): string => (c.breaking ? 'breaking' : 'compatible');
const PROVENANCE: Record<string, string> = {
  'structural,semantic': 'type-check + API diff',
  semantic: 'type-check',
  structural: 'API diff',
};
const provenance = (f: Finding): string => PROVENANCE[f.engines.join(',')] ?? f.engines.join(' + ');

function findingLines(f: Finding): string[] {
  const head = `- ${f.severity === 'breaking' ? '✖' : '⚠'} ${code(`${f.file}:${f.line}:${f.column}`)} ${code(f.path)} _(${provenance(f)})_`;
  const detail = f.semantic ? `TS${f.semantic.code}: ${f.semantic.message.split('\n')[0] ?? ''}` : (f.structural?.reasons[0] ?? f.structural?.deprecated ?? '');
  const lines = [head];
  if (detail) lines.push(`  - ${detail}`);
  if (f.semantic && f.structural?.reasons[0]) lines.push(`  - ${f.structural.reasons[0]}`);
  return lines;
}

const plural = (n: number, one: string, many = `${one}s`): string => (n === 1 ? one : many);

function transitiveLines(report: Report): string[] {
  const views = transitiveView(report);
  if (!views.length) return [];
  const out = ['', '### Breaking changes in dependencies exposed by its types'];
  for (const { impact, shown, hidden } of views) {
    out.push('', `#### ${code(transitiveTitle(impact))}`, `_${transitiveVia(impact)}_`, '');
    for (const c of shown) out.push(`- ✖ ${code(c.name)} ${c.reasons[0] ? `— ${c.reasons[0]}` : c.change}`);
    if (hidden) out.push(`- … and ${hidden} more`);
  }
  return out;
}

export function renderMarkdown(report: Report): string {
  const s = report.summary;
  const out: string[] = [];
  out.push(`## Blast radius: ${report.package ? `${code(report.package)} ` : ''}${code(report.from)} → ${code(report.to)}`, '');
  if (!s.total) {
    out.push('No public API changes detected.');
    out.push(...transitiveLines(report));
    return `${out.join('\n')}\n`;
  }
  out.push(`${s.total} API ${plural(s.total, 'change')}: ${s.breaking} breaking, ${s.added} added, ${s.removed} removed, ${s.renamed} renamed, ${s.changed} changed.`);
  if (report.scanned) {
    out.push('', s.callSites
      ? `**${s.callSites} ${plural(s.callSites, 'place')} in your code touch${s.callSites === 1 ? 'es' : ''} changed APIs** (${s.impactedSymbols} ${plural(s.impactedSymbols, 'symbol')}).`
      : 'None of your call sites use a changed API.');
  }
  if (report.baseline && report.baseline.suppressed > 0) {
    out.push('', `_${report.baseline.suppressed} known ${plural(report.baseline.suppressed, 'finding')} accepted by the baseline._`);
  }
  if (report.ignored) out.push('', `_${report.ignored} ${plural(report.ignored, 'finding')} matched ignore rules (config file or inline comments)._`);
  if (report.findings.length) {
    out.push('', `### Findings (${report.summary.confirmed} confirmed by the type-check)`, '');
    for (const f of report.findings.slice(0, MAX_FINDINGS)) out.push(...findingLines(f));
    if (report.findings.length > MAX_FINDINGS) out.push(`- … and ${report.findings.length - MAX_FINDINGS} more`);
  }
  if (report.impacted.length) {
    out.push('', '### Affected call sites');
    for (const i of report.impacted) {
      out.push('', `#### ${code(i.name)} (${i.change}, ${label(i)})`);
      for (const r of i.reasons) out.push(`- ${r}`);
      for (const site of i.sites.slice(0, MAX_SITES)) out.push(`- ${code(`${site.file}:${site.line}`)}`);
      if (i.sites.length > MAX_SITES) out.push(`- … and ${i.sites.length - MAX_SITES} more`);
    }
  }
  out.push(...transitiveLines(report));
  const { shown: noted, hidden } = notedChanges(report);
  if (noted.length) {
    out.push('', '### Release notes', '');
    for (const { change, notes } of noted) {
      out.push(`- ${code(change.name)}`);
      for (const n of notes) out.push(`  - _${noteSource(n)}:_ ${n.text.replace(/\r?\n/g, ' ')}`);
    }
    if (hidden) out.push(`- … and ${hidden} more ${plural(hidden, 'change')} with notes`);
  }
  out.push('', '### All API changes', '', '| Symbol | Change | Impact | Detail |', '| --- | --- | --- | --- |');
  for (const c of report.changes) {
    const detail = c.reasons.length ? c.reasons.join('; ') : c.change === 'added' ? 'new export' : '';
    out.push(`| ${code(c.name)} | ${c.change} | ${label(c)} | ${detail.replace(/\|/g, '\\|')} |`);
  }
  return `${out.join('\n')}\n`;
}
