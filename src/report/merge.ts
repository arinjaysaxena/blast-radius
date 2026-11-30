// Merge the structural engine (what changed) and the semantic engine (what breaks here) into one finding list.
import type { ApiChange, CallSite, Finding, StructuralEvidence } from '../model/types.js';
import type { SemanticFinding } from '../upgrade/delta.js';
import { changeAffectsSite } from '../usage/map.js';

const evidenceOf = (e: ApiChange): StructuralEvidence => ({
  change: e.change,
  reasons: e.reasons,
  ...(e.rules ? { rules: e.rules } : {}),
  ...(e.confidence !== undefined ? { confidence: e.confidence } : {}),
  ...(e.renamedTo ? { renamedTo: e.renamedTo } : {}),
  ...(e.deprecated !== undefined ? { deprecated: e.deprecated } : {}),
});

const locKey = (file: string, line: number, symbol: string): string => `${file}:${line}:${symbol}`;

/**
 * One finding per place that an upgrade affects.
 *
 * - Structural findings: a breaking or deprecated change whose symbol is used at a call site.
 * - Semantic findings: a diagnostic only the new version produces, on a line that uses the package.
 * - When both land on the same line and symbol, the semantic finding carries the structural evidence as well and the
 *   structural duplicate is dropped, so the report shows one entry with both engines named.
 */
export function mergeFindings(entries: ApiChange[], sites: CallSite[], semantic: SemanticFinding[]): Finding[] {
  const structural = new Map<string, Finding>();
  // A subpath export that re-exports the root (`./esm.mjs#X` next to `X`) yields the same change twice; the plain name wins.
  const ordered = [...entries].sort((a, b) => Number(a.name.includes('#')) - Number(b.name.includes('#')));
  for (const entry of ordered) {
    if (entry.change === 'added' || (!entry.breaking && entry.deprecated === undefined)) continue;
    for (const site of sites.filter((s) => changeAffectsSite(entry.name, s))) {
      const key = `${locKey(site.file, site.line, site.symbol)}:${site.column}:${site.path ?? site.symbol}`;
      if (structural.has(key)) continue;
      structural.set(key, {
        id: `${site.file}:${site.line}:${site.column}:${site.path ?? site.symbol}`,
        severity: entry.breaking ? 'breaking' : 'deprecated',
        symbol: site.symbol,
        path: site.path ?? site.symbol,
        file: site.file,
        line: site.line,
        column: site.column,
        engines: ['structural'],
        structural: evidenceOf(entry),
      });
    }
  }

  const absorbed = new Set<string>();
  const findings: Finding[] = [];
  for (const d of semantic) {
    const lineKey = locKey(d.file, d.line, d.symbol);
    const match = [...structural.entries()].find(([, f]) => locKey(f.file, f.line, f.symbol) === lineKey);
    if (match) absorbed.add(match[0]);
    findings.push({
      id: `${d.file}:${d.line}:${d.column}:TS${d.code}`,
      severity: 'breaking',
      symbol: d.symbol,
      path: d.path,
      file: d.file,
      line: d.line,
      column: d.column,
      engines: match ? ['structural', 'semantic'] : ['semantic'],
      ...(match?.[1].structural ? { structural: match[1].structural } : {}),
      semantic: { code: d.code, message: d.message },
    });
  }
  for (const [key, f] of structural) if (!absorbed.has(key)) findings.push(f);
  return findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column || a.id.localeCompare(b.id));
}
