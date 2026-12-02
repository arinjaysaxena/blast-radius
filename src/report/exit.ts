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

/** Breaking changes of dependencies' types that reach users through the package. */
export function transitiveBreaking(report: Report): number {
  return (report.transitive ?? []).reduce((n, t) => n + t.breaking.length, 0);
}

/** The package's own breaking API changes plus those that arrive through a dependency's types. */
export function breakingTotal(report: Report): number {
  return report.summary.breaking + transitiveBreaking(report);
}
