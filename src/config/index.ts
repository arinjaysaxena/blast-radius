// Project configuration: `blast-radius.config.json` supplies defaults for CLI flags and `ignore` rules that drop
// findings in code you do not want to hear about (tests, generated files, APIs you handle another way).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Finding, Report } from '../model/types.js';

export const CONFIG_FILE = 'blast-radius.config.json';

export interface IgnoreRules {
  /** Globs matched against the member path below the export (`ZodError.errors`); `*` stays inside a segment, `**` crosses dots. */
  symbols: string[];
  /** Globs matched against the file relative to the project, with forward slashes (`**\/*.test.ts`). */
  files: string[];
}

export interface FileConfig {
  format?: 'text' | 'md' | 'json' | 'sarif' | 'html' | 'github' | 'junit' | 'codequality' | 'csv' | 'checkstyle';
  failOn?: 'none' | 'deprecated' | 'breaking';
  offline?: boolean;
  typesFallback?: boolean;
  changelog?: boolean;
  transitive?: boolean;
  cache?: boolean;
  maxFiles?: number;
  jobs?: number;
  /** Baseline file, relative to the directory of the config file. */
  baseline?: string;
  ignore?: Partial<IgnoreRules>;
}

/** A configuration file that cannot be read or has the wrong shape. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

const FORMATS = ['text', 'md', 'json', 'sarif', 'html', 'github', 'junit', 'codequality', 'csv', 'checkstyle'] as const;
const FAIL_LEVELS = ['none', 'deprecated', 'breaking'] as const;
const KEYS = new Set(['$schema', 'format', 'failOn', 'offline', 'typesFallback', 'changelog', 'transitive', 'cache', 'maxFiles', 'jobs', 'baseline', 'ignore']);

/** Validate the text of a config file; unknown keys are errors so that typos do not silently disable a rule. */
export function parseConfig(text: string, label = CONFIG_FILE): FileConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConfigError(`${label} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  const fail = (why: string): never => { throw new ConfigError(`${label}: ${why}`); };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('expected a JSON object');
  const doc = raw as Record<string, unknown>;
  for (const key of Object.keys(doc)) if (!KEYS.has(key)) fail(`unknown option "${key}" (known: ${[...KEYS].join(', ')})`);
  if (doc['$schema'] !== undefined && typeof doc['$schema'] !== 'string') fail('"$schema" must be a string');
  const out: FileConfig = {};
  const oneOf = <T extends string>(key: string, allowed: readonly T[]): T | undefined => {
    const v = doc[key];
    if (v === undefined) return undefined;
    if (typeof v !== 'string' || !allowed.includes(v as T)) return fail(`"${key}" must be one of ${allowed.join(', ')}`);
    return v as T;
  };
  const bool = (key: 'offline' | 'typesFallback' | 'changelog' | 'transitive' | 'cache'): void => {
    const v = doc[key];
    if (v === undefined) return;
    if (typeof v !== 'boolean') fail(`"${key}" must be true or false`);
    out[key] = v as boolean;
  };
  const count = (key: 'maxFiles' | 'jobs'): void => {
    const v = doc[key];
    if (v === undefined) return;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) fail(`"${key}" must be a positive integer`);
    out[key] = v as number;
  };
  const format = oneOf('format', FORMATS);
  if (format) out.format = format;
  const failOn = oneOf('failOn', FAIL_LEVELS);
  if (failOn) out.failOn = failOn;
  for (const k of ['offline', 'typesFallback', 'changelog', 'transitive', 'cache'] as const) bool(k);
  count('maxFiles');
  count('jobs');
  if (doc['baseline'] !== undefined) {
    if (typeof doc['baseline'] !== 'string' || doc['baseline'] === '') fail('"baseline" must be a file path');
    out.baseline = doc['baseline'] as string;
  }
  if (doc['ignore'] !== undefined) {
    const ig = doc['ignore'];
    if (typeof ig !== 'object' || ig === null || Array.isArray(ig)) return fail('"ignore" must be an object with "symbols" and/or "files"');
    const rules: Partial<IgnoreRules> = {};
    for (const [k, v] of Object.entries(ig as Record<string, unknown>)) {
      if (k !== 'symbols' && k !== 'files') fail(`unknown ignore rule "${k}" (known: symbols, files)`);
      if (!Array.isArray(v) || v.some((p) => typeof p !== 'string' || p === '')) fail(`"ignore.${k}" must be an array of non-empty glob strings`);
      rules[k as 'symbols' | 'files'] = v as string[];
    }
    out.ignore = rules;
  }
  return out;
}

export interface LoadedConfig {
  config: FileConfig;
  /** Absolute path of the file that was read. */
  file: string;
}

/**
 * Read an explicit config file (which must exist) or look for `blast-radius.config.json` in each of `searchDirs` in
 * turn, using the first one found. Returns null when nothing is configured.
 */
export function loadConfig(opts: { explicit?: string | null; searchDirs: readonly string[]; cwd: string }): LoadedConfig | null {
  const read = (file: string): LoadedConfig => {
    try {
      return { config: parseConfig(readFileSync(file, 'utf8'), file), file };
    } catch (e) {
      if (e instanceof ConfigError) throw e;
      throw new ConfigError(`cannot read ${file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  if (opts.explicit) {
    const file = resolve(opts.cwd, opts.explicit);
    if (!existsSync(file)) throw new ConfigError(`config file not found: ${file}`);
    return read(file);
  }
  for (const dir of opts.searchDirs) {
    const file = join(resolve(opts.cwd, dir), CONFIG_FILE);
    if (existsSync(file)) return read(file);
  }
  return null;
}

/** Directory a config's relative paths (the baseline) are resolved against. */
export const configDir = (loaded: LoadedConfig): string => dirname(loaded.file);

/**
 * Translate a glob to an anchored regular expression: `**` matches across `/` (and `.` for symbol paths), `*` and `?`
 * stay within one segment, `{a,b}` is an alternation. Everything else is literal.
 */
export function globToRegExp(glob: string, sep: '/' | '.' = '/'): RegExp {
  const seg = sep === '/' ? '[^/]' : '[^.]';
  let re = '';
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob.charAt(i);
    if (c === '*' && glob.charAt(i + 1) === '*') {
      i++;
      // `**/` also matches zero directories: `**/x.ts` matches `x.ts`.
      if (sep === '/' && glob.charAt(i + 1) === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
    } else if (c === '*') re += `${seg}*`;
    else if (c === '?') re += seg;
    else if (c === '{') { braces++; re += '(?:'; }
    else if (c === '}' && braces > 0) { braces--; re += ')'; }
    else if (c === ',' && braces > 0) re += '|';
    else re += c.replace(/[.+^$()|[\]\\{}]/g, '\\$&');
  }
  return new RegExp(`^${re}${')'.repeat(braces)}$`);
}

export interface IgnoreResult {
  report: Report;
  /** Findings removed by the rules. */
  ignored: number;
}

/**
 * Remove the findings that match an ignore rule (a finding is dropped when it matches any symbol glob or any file
 * glob). The report records the number in `ignored` and recomputes the finding counters.
 */
export function applyIgnore(report: Report, rules: Partial<IgnoreRules>): IgnoreResult {
  const symbols = (rules.symbols ?? []).map((g) => globToRegExp(g, '.'));
  const files = (rules.files ?? []).map((g) => globToRegExp(g, '/'));
  if (!symbols.length && !files.length) return { report, ignored: 0 };
  const hit = (f: Finding): boolean =>
    symbols.some((r) => r.test(f.path)) || files.some((r) => r.test(f.file.replaceAll('\\', '/').replace(/^\.\//, '')));
  const kept = report.findings.filter((f) => !hit(f));
  const ignored = report.findings.length - kept.length;
  if (ignored === 0) return { report, ignored };
  const next: Report = {
    ...report,
    summary: { ...report.summary, findings: kept.length, confirmed: kept.filter((f) => f.engines.includes('semantic')).length },
    findings: kept,
    ignored: (report.ignored ?? 0) + ignored,
  };
  return { report: next, ignored };
}
