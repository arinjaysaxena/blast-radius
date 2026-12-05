// TeamCity service messages: `##teamcity[inspection …]` lines feed the build's Inspections tab (file, line, severity)
// without a plugin or an uploaded artifact.
import type { Finding, Report } from '../model/types.js';
import { messageOf } from './sarif.js';

export interface TeamCityOptions {
  /** Project directory relative to the checkout root, so file paths match the files TeamCity shows. */
  pathPrefix?: string;
}

/** Escape a service-message value: `|` first, then quotes, brackets, line breaks and every non-ASCII character. */
export const escapeTeamCity = (s: string): string => {
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === '|') out += '||';
    else if (ch === "'") out += "|'";
    else if (ch === '\n') out += '|n';
    else if (ch === '\r') out += '|r';
    else if (ch === '[') out += '|[';
    else if (ch === ']') out += '|]';
    else if (cp > 126) out += cp > 0xffff ? hex(ch.charCodeAt(0)) + hex(ch.charCodeAt(1)) : hex(cp);
    else out += ch;
  }
  return out;
};

// Astral characters are sent as their two UTF-16 units, which is what TeamCity decodes.
const hex = (n: number): string => `|0x${n.toString(16).padStart(4, '0')}`;

const repoPath = (file: string, prefix: string): string =>
  `${prefix}/${file}`.split(/[\\/]+/).filter((p) => p && p !== '.').join('/');

interface Rule { id: string; name: string; description: string }

const BREAKING: Rule = { id: 'breaking-change', name: 'Breaking change', description: 'A symbol the project uses changed in a way that breaks callers.' };
const DEPRECATED: Rule = { id: 'deprecated-api', name: 'Deprecated API', description: 'A symbol the project uses is marked @deprecated in the new version.' };
const typeError = (code: number): Rule => ({ id: `TS${code}`, name: `TS${code} after upgrade`, description: `TypeScript reports error TS${code} once the package is upgraded.` });

const ruleOf = (f: Finding): Rule => (f.semantic ? typeError(f.semantic.code) : f.severity === 'breaking' ? BREAKING : DEPRECATED);

const message = (name: string, attrs: Record<string, string | number>): string =>
  `##teamcity[${name} ${Object.entries(attrs).map(([k, v]) => `${k}='${escapeTeamCity(String(v))}'`).join(' ')}]`;

/**
 * One `inspectionType` per rule that occurs, then one `inspection` per finding (breaking is an ERROR, deprecated a
 * WARNING), then a `buildStatisticValue` with the breaking count for build-failure conditions. Exit status stays
 * with `--fail-on`.
 */
export function renderTeamCity(report: Report, opts: TeamCityOptions = {}): string {
  const prefix = opts.pathPrefix ?? '';
  const rules = new Map<string, Rule>();
  for (const f of report.findings) {
    const r = ruleOf(f);
    if (!rules.has(r.id)) rules.set(r.id, r);
  }
  const lines: string[] = [];
  for (const r of rules.values()) {
    lines.push(message('inspectionType', { id: r.id, name: r.name, category: 'blast-radius', description: r.description }));
  }
  for (const f of report.findings) {
    lines.push(message('inspection', {
      typeId: ruleOf(f).id, message: messageOf(f, report), file: repoPath(f.file, prefix), line: Math.max(1, f.line),
      SEVERITY: f.severity === 'breaking' ? 'ERROR' : 'WARNING',
    }));
  }
  const breaking = report.findings.filter((f) => f.severity === 'breaking').length;
  lines.push(message('buildStatisticValue', { key: 'blastRadiusBreaking', value: breaking }));
  return `${lines.join('\n')}\n`;
}
