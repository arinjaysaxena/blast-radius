// Analyse every bumped direct dependency of a pull request and combine the results.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Baseline } from '../baseline/index.js';
import { run } from '../cli/run.js';
import type { SpecResolver } from '../cli/run.js';
import type { DiffCache } from '../diff/index.js';
import type { Report } from '../model/types.js';
import { breakingTotal, buildSarif, renderMarkdown, transitiveBreaking } from '../report/index.js';
import { LOCKFILES, LockfileError, diffLockfiles } from './lockfile.js';
import type { Bump, LockfileKind, Manifest } from './lockfile.js';

/** Reads a file as it was at the base commit of the pull request; null when it did not exist there. */
export type BaseReader = (relPath: string) => string | null;

export interface BumpResult {
  bump: Bump;
  /** Present when the analysis ran. */
  report?: Report;
  /** Present when it could not run (package unavailable, no types, ...). */
  error?: string;
}

export interface BumpAnalysis {
  lockfile: string | null;
  results: BumpResult[];
}

export interface AnalyseOptions {
  /** Project directory (the one holding package.json and the lockfile). */
  project: string;
  /** Explicit lockfile name, relative to the project; auto-detected when empty. */
  lockfile: string;
  readBase: BaseReader;
  resolver: SpecResolver;
  /** Reuses package diffs across runs. */
  diffCache?: DiffCache;
  /** Include devDependencies in the analysis. */
  includeDev: boolean;
  /** Findings to accept in every report (see `applyBaseline`). */
  baseline?: Baseline | null;
  warn: (message: string) => void;
}

/** Production base reader: `git show <ref>:./<path>` from inside the project directory. */
export function gitBaseReader(project: string, ref: string): BaseReader {
  return (relPath) => {
    try {
      return execFileSync('git', ['show', `${ref}:./${relPath}`], { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 });
    } catch {
      return null;
    }
  };
}

function parseManifest(text: string, what: string): Manifest {
  try {
    return JSON.parse(text) as Manifest;
  } catch (e) {
    throw new LockfileError(`${what} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function findLockfile(project: string, explicit: string): { file: string; kind: LockfileKind } | null {
  if (explicit) {
    const known = LOCKFILES.find((l) => explicit.replace(/\\/g, '/').endsWith(l.file));
    if (!known) throw new LockfileError(`unsupported lockfile "${explicit}" (expected package-lock.json, pnpm-lock.yaml or yarn.lock)`);
    return { file: explicit, kind: known.kind };
  }
  return LOCKFILES.find((l) => existsSync(join(project, l.file))) ?? null;
}

/** Diff the lockfile against the base revision and analyse each bumped direct dependency. */
export async function analyseBumps(opts: AnalyseOptions): Promise<BumpAnalysis> {
  const lock = findLockfile(opts.project, opts.lockfile);
  if (!lock) throw new LockfileError('no package-lock.json, pnpm-lock.yaml or yarn.lock found in the project');
  const headLock = readFileSync(join(opts.project, lock.file), 'utf8');
  const baseLock = opts.readBase(lock.file);
  if (baseLock === null) return { lockfile: lock.file, results: [] };
  const baseManifestText = opts.readBase('package.json');
  const headManifest = parseManifest(readFileSync(join(opts.project, 'package.json'), 'utf8'), 'package.json');
  const baseManifest = baseManifestText === null ? headManifest : parseManifest(baseManifestText, 'package.json at the base revision');

  const bumps = diffLockfiles(lock.kind, { lock: baseLock, manifest: baseManifest }, { lock: headLock, manifest: headManifest }).filter((b) => opts.includeDev || !b.dev);
  const results: BumpResult[] = [];
  for (const bump of bumps) {
    try {
      const { report } = await run(
        { old: `${bump.name}@${bump.from}`, new: `${bump.name}@${bump.to}`, project: opts.project, format: 'json', baseline: opts.baseline ?? null },
        { resolver: opts.resolver, warn: opts.warn, ...(opts.diffCache ? { diffCache: opts.diffCache } : {}) },
      );
      results.push({ bump, report });
    } catch (e) {
      results.push({ bump, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { lockfile: lock.file, results };
}

const code = (s: string): string => `\`${s.replace(/`/g, "'")}\``;

function verdict(r: BumpResult): string {
  if (r.error !== undefined) return 'not analysed';
  const report = r.report;
  if (!report) return 'no API changes';
  const viaDeps = transitiveBreaking(report);
  const breaking = breakingTotal(report);
  if (breaking) return viaDeps ? `${breaking} breaking (${viaDeps} via dependencies)` : `${breaking} breaking`;
  if (report.baseline && report.summary.breaking > 0) return `no new breaking (${report.baseline.suppressed} accepted)`;
  return report.summary.total ? 'compatible' : 'no API changes';
}

/** One sticky-comment body covering every bump: a summary table plus a collapsible section per package. */
export function renderBumps(analysis: BumpAnalysis): string {
  const out: string[] = ['## Blast radius', ''];
  if (!analysis.results.length) {
    out.push('No direct dependency versions changed in this pull request.');
    return `${out.join('\n')}\n`;
  }
  const breaking = analysis.results.filter((r) => r.report && breakingTotal(r.report) > 0).length;
  out.push(`${analysis.results.length} dependency ${analysis.results.length === 1 ? 'bump' : 'bumps'} analysed${analysis.lockfile ? ` from ${code(analysis.lockfile)}` : ''}; ${breaking} with breaking changes.`, '');
  out.push('| Package | Change | Verdict | Affected call sites |', '| --- | --- | --- | --- |');
  for (const r of analysis.results) {
    const sites = r.report ? String(r.report.summary.callSites) : '–';
    out.push(`| ${code(r.bump.name)}${r.bump.dev ? ' (dev)' : ''} | ${code(r.bump.from)} → ${code(r.bump.to)} | ${verdict(r)} | ${sites} |`);
  }
  for (const r of analysis.results) {
    const open = r.report && breakingTotal(r.report) > 0 ? ' open' : '';
    out.push('', `<details${open}>`, `<summary>${code(r.bump.name)} ${r.bump.from} → ${r.bump.to}: ${verdict(r)}</summary>`, '');
    if (r.error !== undefined) out.push(`Could not analyse this bump: ${r.error}`);
    else if (r.report) out.push(renderMarkdown(r.report).replace(/^## /m, '### ').trimEnd());
    out.push('', '</details>');
  }
  return `${out.join('\n')}\n`;
}

/** Total breaking changes across all analysed bumps, including those that arrive through a dependency's types. */
export function breakingCount(analysis: BumpAnalysis): number {
  return analysis.results.reduce((n, r) => n + (r.report ? breakingTotal(r.report) : 0), 0);
}

/** One SARIF document with a run per bumped package, each in its own code-scanning category. */
export function combinedSarif(analysis: BumpAnalysis, uriPrefix: string): object {
  const runs = analysis.results.flatMap((r) => {
    if (!r.report) return [];
    const doc = buildSarif(r.report, { uriPrefix }) as { runs: object[] };
    return doc.runs.map((run) => ({ ...run, automationDetails: { id: `blast-radius/${r.bump.name}/` } }));
  });
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs,
  };
}
