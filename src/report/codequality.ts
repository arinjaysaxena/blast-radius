// GitLab Code Quality (a subset of the Code Climate issue format): merge requests show new and fixed findings in
// the pipeline widget and inline in the diff, with no upload step beyond declaring the file as an artifact report.
import { createHash } from 'node:crypto';
import type { Finding, Report } from '../model/types.js';
import { messageOf } from './sarif.js';

export interface CodeQualityOptions {
  /** Project directory relative to the repository root, so paths match files in the merge request diff. */
  pathPrefix?: string;
}

export type CodeQualitySeverity = 'info' | 'minor' | 'major' | 'critical' | 'blocker';

export interface CodeQualityIssue {
  type: 'issue';
  check_name: string;
  description: string;
  categories: string[];
  severity: CodeQualitySeverity;
  fingerprint: string;
  location: { path: string; lines: { begin: number } };
}

const repoPath = (file: string, prefix: string): string =>
  `${prefix}/${file}`.split(/[\\/]+/).filter((p) => p && p !== '.').join('/');

/** Stable across runs so GitLab can tell a new finding from one that was already there. */
function fingerprint(f: Finding, path: string, report: Report): string {
  return createHash('sha256').update([report.package ?? '', f.id, f.symbol, f.path, path, f.line].join('\0')).digest('hex').slice(0, 32);
}

function checkName(f: Finding): string {
  if (f.semantic) return `blast-radius/TS${f.semantic.code}`;
  return f.severity === 'breaking' ? 'blast-radius/breaking-change' : 'blast-radius/deprecated-api';
}

/** Breaking findings are `critical` (`blocker` when the type-check proved the break), deprecations `minor`. */
export function buildCodeQuality(report: Report, opts: CodeQualityOptions = {}): CodeQualityIssue[] {
  const prefix = opts.pathPrefix ?? '';
  const seen = new Set<string>();
  const issues: CodeQualityIssue[] = [];
  for (const f of report.findings) {
    const path = repoPath(f.file, prefix);
    const fp = fingerprint(f, path, report);
    if (seen.has(fp)) continue; // GitLab requires unique fingerprints
    seen.add(fp);
    issues.push({
      type: 'issue',
      check_name: checkName(f),
      description: messageOf(f, report),
      categories: f.severity === 'breaking' ? ['Compatibility', 'Bug Risk'] : ['Compatibility'],
      severity: f.severity !== 'breaking' ? 'minor' : f.semantic ? 'blocker' : 'critical',
      fingerprint: fp,
      location: { path, lines: { begin: Math.max(1, f.line) } },
    });
  }
  return issues;
}

export const renderCodeQuality = (report: Report, opts: CodeQualityOptions = {}): string =>
  `${JSON.stringify(buildCodeQuality(report, opts), null, 2)}\n`;
