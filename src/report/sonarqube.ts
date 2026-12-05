// SonarQube generic issue import (`sonar.externalIssuesReportPaths`): findings show up as external issues on the
// project's files without a plugin. Uses the long-standing flat format that every SonarQube and SonarCloud release reads.
import type { Finding, Report } from '../model/types.js';
import { messageOf } from './sarif.js';

export interface SonarQubeOptions {
  /** Project directory relative to the repository root, so paths match the files Sonar analyses. */
  pathPrefix?: string;
}

export type SonarSeverity = 'BLOCKER' | 'CRITICAL' | 'MAJOR' | 'MINOR' | 'INFO';

export interface SonarIssue {
  engineId: 'blast-radius';
  ruleId: string;
  severity: SonarSeverity;
  type: 'BUG' | 'CODE_SMELL';
  primaryLocation: { message: string; filePath: string; textRange: { startLine: number } };
}

export interface SonarReport {
  issues: SonarIssue[];
}

const repoPath = (file: string, prefix: string): string =>
  `${prefix}/${file}`.split(/[\\/]+/).filter((p) => p && p !== '.').join('/');

const ruleOf = (f: Finding): string => (f.semantic ? `TS${f.semantic.code}` : f.severity === 'breaking' ? 'breaking-change' : 'deprecated-api');

/** A proven type error is `CRITICAL`, any other breaking change `MAJOR` and a deprecation `MINOR` (a code smell, not a bug). */
export function buildSonarQube(report: Report, opts: SonarQubeOptions = {}): SonarReport {
  const prefix = opts.pathPrefix ?? '';
  const issues: SonarIssue[] = report.findings.map((f) => ({
    engineId: 'blast-radius',
    ruleId: ruleOf(f),
    severity: f.severity !== 'breaking' ? 'MINOR' : f.semantic ? 'CRITICAL' : 'MAJOR',
    type: f.severity === 'breaking' ? 'BUG' : 'CODE_SMELL',
    primaryLocation: { message: messageOf(f, report), filePath: repoPath(f.file, prefix), textRange: { startLine: Math.max(1, f.line) } },
  }));
  return { issues };
}

export const renderSonarQube = (report: Report, opts: SonarQubeOptions = {}): string => `${JSON.stringify(buildSonarQube(report, opts), null, 2)}\n`;
