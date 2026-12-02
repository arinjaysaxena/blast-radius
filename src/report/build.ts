// Combine diff entries and call sites into one report object.
import { summarize } from '../diff/diff.js';
import type { ApiChange, CallSite, Report, TransitiveImpact } from '../model/types.js';
import type { UpgradeResult } from '../upgrade/delta.js';
import { mapChangesToSites } from '../usage/map.js';
import { mergeFindings } from './merge.js';

export interface ReportMeta {
  pkg?: string | null;
  oldLabel?: string;
  newLabel?: string;
  scanned?: boolean;
  /** Result of the semantic engine; omit when it did not run. */
  upgrade?: Pick<UpgradeResult, 'findings' | 'filesChecked' | 'unrelated'> | null;
  /** Breaking changes in dependencies whose types the package exposes. */
  transitive?: TransitiveImpact[];
}

/** `sites` may be empty when no project was scanned. */
export function buildReport(entries: ApiChange[], sites: CallSite[], meta: ReportMeta = {}): Report {
  const mapped = mapChangesToSites(entries, sites);
  const findings = mergeFindings(entries, sites, meta.upgrade?.findings ?? []);
  return {
    schemaVersion: 1,
    package: meta.pkg ?? null,
    from: meta.oldLabel ?? 'old',
    to: meta.newLabel ?? 'new',
    scanned: Boolean(meta.scanned),
    summary: { ...summarize(entries), impactedSymbols: mapped.impacted.length, callSites: mapped.totalSites,
      findings: findings.length, confirmed: findings.filter((f) => f.engines.includes('semantic')).length },
    changes: entries,
    impacted: mapped.impacted.map(({ entry, sites: s }) => ({
      name: entry.name,
      change: entry.change,
      breaking: entry.breaking,
      renamedTo: entry.renamedTo ?? null,
      reasons: entry.reasons,
      sites: s.map((x) => ({ file: x.file, line: x.line, column: x.column, kind: x.kind })),
    })),
    untouched: mapped.untouched.map((e) => e.name),
    findings,
    semantic: meta.upgrade ? { filesChecked: meta.upgrade.filesChecked, unrelated: meta.upgrade.unrelated } : null,
    ...(meta.transitive?.length ? { transitive: meta.transitive } : {}),
  };
}
