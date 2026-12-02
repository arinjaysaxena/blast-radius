import type { Report } from '../model/types.js';

export type FailLevel = 'none' | 'deprecated' | 'breaking';

/** Whether a report crosses the `--fail-on` threshold: `breaking` also covers confirmed type errors and breaking changes that arrive through a dependency's types, `deprecated` adds deprecations. */
export function exceedsThreshold(report: Report, level: FailLevel): boolean {
  if (level === 'none') return false;
  const s = report.summary;
  const breaking = s.breaking > 0 || s.confirmed > 0 || (report.transitive ?? []).length > 0;
  if (level === 'breaking') return breaking;
  return breaking || report.findings.length > 0 || report.changes.some((c) => c.deprecated !== undefined);
}
