import type { Report } from '../model/types.js';

export type FailLevel = 'none' | 'deprecated' | 'breaking';

/** Whether a report crosses the `--fail-on` threshold: `breaking` also covers confirmed type errors and breaking changes that arrive through a dependency's types, `deprecated` adds deprecations. */
export function exceedsThreshold(report: Report, level: FailLevel): boolean {
  if (level === 'none') return false;
  // With a baseline only findings that are not accepted yet count: the API-level counters still include them.
  if (report.baseline || report.ignored) {
    const newBreaking = report.findings.some((f) => f.severity === 'breaking') || (report.transitive ?? []).length > 0;
    return level === 'breaking' ? newBreaking : newBreaking || report.findings.length > 0;
  }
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
  // With a baseline the package's own breaks only count where they hit code that is not accepted yet.
  const own = report.baseline || report.ignored ? report.findings.filter((f) => f.severity === 'breaking').length : report.summary.breaking;
  return own + transitiveBreaking(report);
}
