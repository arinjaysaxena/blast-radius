// Baselines: accept the findings that already exist so that only new ones fail a build.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Finding, FindingSeverity, Report } from '../model/types.js';

export const BASELINE_VERSION = 1;

/**
 * A group of known findings. Line numbers are deliberately not part of the identity so that editing a file does not
 * resurrect accepted findings; `count` limits how many findings of the group are accepted.
 */
export interface BaselineEntry {
  package: string;
  severity: FindingSeverity;
  /** Member path below the export, e.g. `ZodError.errors`. */
  path: string;
  /** File relative to the scanned project, with forward slashes. */
  file: string;
  /** TypeScript diagnostic code for findings proven by the type-check. */
  code?: number;
  count: number;
}

export interface Baseline {
  version: typeof BASELINE_VERSION;
  entries: BaselineEntry[];
}

/** Thrown for unreadable or malformed baseline files. */
export class BaselineError extends Error {
  override readonly name = 'BaselineError';
}

export const emptyBaseline = (): Baseline => ({ version: BASELINE_VERSION, entries: [] });

const keyOf = (pkg: string, f: Pick<Finding, 'severity' | 'path' | 'file' | 'semantic'>): string =>
  JSON.stringify([pkg, f.severity, f.path, f.file.replaceAll('\\', '/'), f.semantic?.code ?? null]);

const entryKey = (e: BaselineEntry): string =>
  JSON.stringify([e.package, e.severity, e.path, e.file, e.code ?? null]);

/** Validate the parsed JSON of a baseline file. */
export function parseBaseline(text: string, label = 'baseline'): Baseline {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new BaselineError(`${label} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  const fail = (why: string): never => { throw new BaselineError(`${label}: ${why}`); };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('expected a JSON object');
  const doc = raw as Record<string, unknown>;
  if (doc['version'] !== BASELINE_VERSION) return fail(`unsupported version ${JSON.stringify(doc['version'])}, expected ${BASELINE_VERSION}`);
  if (!Array.isArray(doc['entries'])) return fail('"entries" must be an array');
  const entries: BaselineEntry[] = doc["entries"].map((item, i) => {
    const e = item as Record<string, unknown> | null;
    if (typeof e !== 'object' || e === null) return fail(`entries[${i}] must be an object`);
    const { package: pkg, severity, path, file, code, count } = e;
    if (typeof pkg !== 'string' || typeof path !== 'string' || typeof file !== 'string') return fail(`entries[${i}] needs string package, path and file`);
    if (severity !== 'breaking' && severity !== 'deprecated') return fail(`entries[${i}].severity must be "breaking" or "deprecated"`);
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) return fail(`entries[${i}].count must be a positive integer`);
    if (code !== undefined && (typeof code !== 'number' || !Number.isInteger(code))) return fail(`entries[${i}].code must be an integer`);
    return { package: pkg, severity, path, file, ...(code !== undefined ? { code } : {}), count };
  });
  return { version: BASELINE_VERSION, entries: sortEntries(entries) };
}

function sortEntries(entries: BaselineEntry[]): BaselineEntry[] {
  return [...entries].sort((a, b) =>
    a.package.localeCompare(b.package) || a.file.localeCompare(b.file) || a.path.localeCompare(b.path) ||
    a.severity.localeCompare(b.severity) || (a.code ?? 0) - (b.code ?? 0));
}

/** Read a baseline file; a missing file is an error unless `allowMissing` is set (then it is empty). */
export function loadBaseline(path: string, opts: { allowMissing?: boolean } = {}): Baseline {
  if (!existsSync(path)) {
    if (opts.allowMissing) return emptyBaseline();
    throw new BaselineError(`baseline file not found: ${path} (create it with --write-baseline)`);
  }
  return parseBaseline(readFileSync(path, 'utf8'), path);
}

export function serializeBaseline(b: Baseline): string {
  return `${JSON.stringify({ version: b.version, entries: sortEntries(b.entries) }, null, 2)}\n`;
}

export function saveBaseline(path: string, b: Baseline): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, serializeBaseline(b));
}

/** The baseline that accepts every finding of `report`; entries of other packages in `existing` are kept. */
export function recordBaseline(report: Report, existing: Baseline = emptyBaseline()): Baseline {
  const pkg = report.package;
  if (!pkg) throw new BaselineError('cannot record a baseline for a report without a package name');
  const counts = new Map<string, BaselineEntry>();
  for (const f of report.findings) {
    const k = keyOf(pkg, f);
    const hit = counts.get(k);
    if (hit) hit.count++;
    else counts.set(k, { package: pkg, severity: f.severity, path: f.path, file: f.file.replaceAll('\\', '/'), ...(f.semantic ? { code: f.semantic.code } : {}), count: 1 });
  }
  const others = existing.entries.filter((e) => e.package !== pkg);
  return { version: BASELINE_VERSION, entries: sortEntries([...others, ...counts.values()]) };
}

export interface BaselineResult {
  report: Report;
  /** Findings accepted by the baseline and removed from the report. */
  suppressed: number;
}

/**
 * Drop the findings the baseline accepts. For every group the first `count` findings (in report order) are accepted;
 * further ones are new and stay. The returned report records the number of suppressed findings in `baseline` and
 * recomputes the finding counters.
 */
export function applyBaseline(report: Report, baseline: Baseline): BaselineResult {
  const pkg = report.package;
  const budget = new Map<string, number>();
  if (pkg) for (const e of baseline.entries) if (e.package === pkg) budget.set(entryKey(e), (budget.get(entryKey(e)) ?? 0) + e.count);
  let suppressed = 0;
  const kept = pkg
    ? report.findings.filter((f) => {
        const k = keyOf(pkg, f);
        const left = budget.get(k) ?? 0;
        if (left <= 0) return true;
        budget.set(k, left - 1);
        suppressed++;
        return false;
      })
    : report.findings;
  const next: Report = {
    ...report,
    summary: { ...report.summary, findings: kept.length, confirmed: kept.filter((f) => f.engines.includes('semantic')).length },
    findings: kept,
    baseline: { suppressed },
  };
  return { report: next, suppressed };
}
