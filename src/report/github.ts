// GitHub Actions workflow commands: findings become annotations on the files of a pull request without any
// upload step (`::error file=…,line=…::message`).
import type { Finding, Report } from '../model/types.js';
import { transitiveBreaking } from './exit.js';
import { messageOf } from './sarif.js';

export interface GithubOptions {
  /** Project directory relative to the repository root, so annotations land on the right files (default: the root). */
  pathPrefix?: string;
}

/** Escape the data part of a workflow command. */
export const escapeData = (s: string): string => s.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

/** Escape a property value, which in addition may contain neither `:` nor `,`. */
export const escapeProperty = (s: string): string => escapeData(s).replaceAll(':', '%3A').replaceAll(',', '%2C');

const command = (level: 'error' | 'warning' | 'notice', props: Record<string, string | number>, message: string): string => {
  const list = Object.entries(props).map(([k, v]) => `${k}=${escapeProperty(String(v))}`).join(',');
  return `::${level}${list ? ` ${list}` : ''}::${escapeData(message)}`;
};

/** Repository-relative path with forward slashes and no `./` segments; annotations match files by this exact string. */
const repoPath = (file: string, prefix: string): string =>
  `${prefix}/${file}`.split(/[\\/]+/).filter((p) => p && p !== '.').join('/');

function titleOf(f: Finding): string {
  if (f.semantic) return `blast-radius: TS${f.semantic.code} after upgrade`;
  return f.severity === 'breaking' ? 'blast-radius: breaking change' : 'blast-radius: deprecated API';
}

/**
 * One workflow command per finding (breaking is an error, deprecated a warning), one warning per dependency whose
 * breaking types leak through the package, and a closing notice with the totals. GitHub shows at most ten
 * annotations of each level per step, so the notice is what stays visible when a report is large.
 */
export function renderGithub(report: Report, opts: GithubOptions = {}): string {
  const prefix = opts.pathPrefix ?? '';
  const lines: string[] = [];
  for (const f of report.findings) {
    lines.push(command(f.severity === 'breaking' ? 'error' : 'warning', {
      file: repoPath(f.file, prefix), line: f.line, col: f.column, title: titleOf(f),
    }, messageOf(f, report)));
  }
  for (const t of report.transitive ?? []) {
    if (t.breaking.length === 0) continue;
    lines.push(command('warning', { title: 'blast-radius: breaking dependency types' },
      `${t.dependency} ${t.from} → ${t.to} changes ${t.breaking.length} type${t.breaking.length === 1 ? '' : 's'} that ${report.package ?? 'the package'} exposes: ${t.breaking.slice(0, 3).map((c) => c.name).join(', ')}`));
  }
  const breaking = report.findings.filter((f) => f.severity === 'breaking').length;
  const deprecated = report.findings.length - breaking;
  const via = transitiveBreaking(report);
  const parts = [`${breaking} breaking`, `${deprecated} deprecated`, ...(via ? [`${via} through dependencies`] : [])];
  const subject = `${report.package ?? 'package'} ${report.from} → ${report.to}`;
  lines.push(command('notice', { title: 'blast-radius' }, `${subject}: ${parts.join(', ')} in ${report.summary.callSites} call sites`));
  return `${lines.join('\n')}\n`;
}
