// Azure Pipelines logging commands: `##vso[task.logissue …]` lines put findings in the run's Issues tab and, with a
// source path, annotate the file in the pull request. Nothing has to be uploaded.
import type { Finding, Report } from '../model/types.js';
import { transitiveBreaking } from './exit.js';
import { messageOf } from './sarif.js';

export interface AzureOptions {
  /** Project directory relative to the repository root, so source paths match the checked-out files. */
  pathPrefix?: string;
}

/** Escape a value the way the agent un-escapes it; `%` first so that later replacements are not escaped twice. */
export const escapeAzure = (s: string): string =>
  s.replaceAll('%', '%AZP25').replaceAll('\r', '%0D').replaceAll('\n', '%0A').replaceAll(';', '%3B').replaceAll(']', '%5D');

const repoPath = (file: string, prefix: string): string =>
  `${prefix}/${file}`.split(/[\\/]+/).filter((p) => p && p !== '.').join('/');

const codeOf = (f: Finding): string => (f.semantic ? `TS${f.semantic.code}` : f.severity === 'breaking' ? 'breaking-change' : 'deprecated-api');

const issue = (type: 'error' | 'warning', props: Record<string, string | number>, message: string): string => {
  const list = Object.entries(props).map(([k, v]) => `${k}=${escapeAzure(String(v))};`).join('');
  return `##vso[task.logissue type=${type};${list}]${escapeAzure(message)}`;
};

/**
 * One issue per finding (breaking is an error, deprecated a warning), one warning per dependency whose breaking
 * types leak through the package, and the breaking count as the `blastRadiusBreaking` pipeline variable so later
 * steps can use it in conditions. The exit status is still decided by `--fail-on`, not by these commands.
 */
export function renderAzure(report: Report, opts: AzureOptions = {}): string {
  const prefix = opts.pathPrefix ?? '';
  const lines: string[] = [];
  for (const f of report.findings) {
    lines.push(issue(f.severity === 'breaking' ? 'error' : 'warning', {
      sourcepath: repoPath(f.file, prefix), linenumber: Math.max(1, f.line), columnnumber: Math.max(1, f.column), code: codeOf(f),
    }, messageOf(f, report)));
  }
  for (const t of report.transitive ?? []) {
    if (t.breaking.length === 0) continue;
    lines.push(issue('warning', { code: 'breaking-dependency-types' },
      `${t.dependency} ${t.from} → ${t.to} changes ${t.breaking.length} type${t.breaking.length === 1 ? '' : 's'} that ${report.package ?? 'the package'} exposes: ${t.breaking.slice(0, 3).map((c) => c.name).join(', ')}`));
  }
  const breaking = report.findings.filter((f) => f.severity === 'breaking').length + transitiveBreaking(report);
  lines.push(`##vso[task.setvariable variable=blastRadiusBreaking;isOutput=true]${breaking}`);
  const subject = `${report.package ?? 'package'} ${report.from} → ${report.to}`;
  lines.push(`${subject}: ${report.findings.length} finding${report.findings.length === 1 ? '' : 's'} in ${report.summary.callSites} call sites`);
  return `${lines.join('\n')}\n`;
}
