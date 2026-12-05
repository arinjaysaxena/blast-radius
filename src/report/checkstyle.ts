// Checkstyle XML: the lingua franca of lint viewers (Jenkins Warnings NG, reviewdog, SonarQube generic imports,
// Phabricator and many editors), so findings show up there without a dedicated integration.
import type { Report } from '../model/types.js';
import { escapeXml } from './junit.js';
import { messageOf } from './sarif.js';

export interface CheckstyleOptions {
  /** Project directory relative to the repository root, so file names match the checkout. */
  pathPrefix?: string;
}

const repoPath = (file: string, prefix: string): string =>
  `${prefix}/${file}`.split(/[\\/]+/).filter((p) => p && p !== '.').join('/');

/** Breaking findings are `error`, deprecations `warning`; each source is `blast-radius.<rule>` or `blast-radius.TS<code>`. */
export function renderCheckstyle(report: Report, opts: CheckstyleOptions = {}): string {
  const prefix = opts.pathPrefix ?? '';
  const files = new Map<string, string[]>();
  for (const f of report.findings) {
    const name = repoPath(f.file, prefix);
    const source = f.semantic ? `TS${f.semantic.code}` : f.severity === 'breaking' ? 'breaking-change' : 'deprecated-api';
    const line = `    <error line="${Math.max(1, f.line)}" column="${Math.max(1, f.column)}" severity="${f.severity === 'breaking' ? 'error' : 'warning'}" message="${escapeXml(messageOf(f, report))}" source="blast-radius.${source}"/>`;
    const list = files.get(name) ?? [];
    list.push(line);
    files.set(name, list);
  }
  const body = [...files.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, lines]) => `  <file name="${escapeXml(name)}">\n${lines.join('\n')}\n  </file>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<checkstyle version="8.0">\n${body.length ? `${body.join('\n')}\n` : ''}</checkstyle>\n`;
}
