// blast-radius CLI entry logic. `main` takes injectable I/O so tests never touch the network or process state.
import { writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { BaselineError, loadBaseline, recordBaseline, saveBaseline } from '../baseline/index.js';
import { ConfigError, loadConfig } from '../config/index.js';
import { UsageError, USAGE, parseArgs } from './args.js';
import { init } from '../init/index.js';
import { isVersionRequest, readVersion } from './version.js';
import { applyConfig } from './config.js';
import type { CliOptions } from './args.js';
import { parseSpec } from '../registry/resolver.js';
import { watchDirs } from './watch.js';
import type { WatchFn } from './watch.js';
import { exceedsThreshold } from '../report/index.js';
import { applyPlan, planFixes, renderPlan } from '../fix/index.js';
import { createDiffCache, createResolver, run } from './run.js';
import type { SpecResolver } from './run.js';
import type { Report } from '../model/types.js';

export { USAGE, UsageError, parseArgs } from './args.js';
export type { CliOptions, OutputFormat } from './args.js';
export { nodeWatch, watchDirs } from './watch.js';
export type { WatchFn, WatchHandle, WatchOptions } from './watch.js';
export { createDiffCache, createResolver, run } from './run.js';
export type { ResolverConfig, RunDeps, RunOptions, RunResult, SpecResolver } from './run.js';

export interface MainDeps {
  /** Normal output (reports, usage). */
  log?: (message: string) => void;
  /** Diagnostics: warnings and errors. */
  warn?: (message: string) => void;
  resolver?: SpecResolver;
  cwd?: string;
  /** Whether stdout is a terminal; decides `--color auto`. */
  isTTY?: boolean;
  env?: Readonly<Record<string, string | undefined>>;
}

/** `--color` wins, then NO_COLOR and FORCE_COLOR, then whether stdout is a terminal. */
export function useColor(mode: 'auto' | 'always' | 'never', isTTY: boolean, env: Readonly<Record<string, string | undefined>>): boolean {
  if (mode !== 'auto') return mode === 'always';
  if (env['NO_COLOR']) return false;
  if (env['FORCE_COLOR'] && env['FORCE_COLOR'] !== '0') return true;
  return isTTY && env['TERM'] !== 'dumb';
}

export interface WatchDeps {
  /** Replaces the file watcher (tests). */
  watch?: WatchFn;
  /** Ends watch mode; by default Ctrl-C does. */
  signal?: AbortSignal;
  /** Quiet period before a re-run, in milliseconds. */
  debounceMs?: number;
}

/** Run the CLI and return the process exit code: 0 ok, 1 when `--fail-on` is crossed, 2 error. */
export async function main(argv: readonly string[], deps: MainDeps & WatchDeps = {}): Promise<number> {
  const log = deps.log ?? ((m: string) => { console.log(m); });
  const warn = deps.warn ?? ((m: string) => { console.error(m); });
  if (isVersionRequest(argv)) {
    const version = readVersion();
    if (version === null) {
      warn('error: cannot determine the blast-radius version (package.json not found)');
      return 2;
    }
    log(`blast-radius ${version}`);
    return 0;
  }
  if (argv[0] === 'init') return initCommand(argv.slice(1), deps.cwd ?? process.cwd(), log, warn);
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    warn(`error: ${e.message}\n${USAGE}`);
    return 2;
  }
  if (opts.help) {
    log(USAGE);
    return 0;
  }
  const cwd = deps.cwd ?? process.cwd();
  let ignore;
  try {
    const loaded = opts.noConfig ? null : loadConfig({ explicit: opts.config, searchDirs: [...(opts.project ? [opts.project] : []), '.'], cwd });
    ({ opts, ignore } = applyConfig(opts, loaded, (m) => { warn(`warning: ${m}`); }));
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    warn(`error: ${e.message}`);
    return 2;
  }
  const analyse = async (): Promise<number> => {
    const resolver =
      deps.resolver ??
      createResolver({ offline: opts.offline, noTypesFallback: opts.noTypesFallback, ...(deps.cwd ? { cwd: deps.cwd } : {}) });
    const color = useColor(opts.color, !opts.out && (deps.isTTY ?? process.stdout.isTTY), deps.env ?? process.env);
    const diffCache = deps.resolver ? undefined : createDiffCache({ disabled: opts.noCache, env: deps.env ?? process.env });
    // Recording needs the unfiltered findings, so the baseline is only applied when it is read.
    const baseline = opts.baseline && !opts.writeBaseline ? loadBaseline(resolve(cwd, opts.baseline)) : null;
    const { report, text } = await run({ ...opts, color, baseline, ignore }, { resolver, diffCache, warn: (m) => { warn(`warning: ${m}`); } });
    if (opts.out) writeFileSync(opts.out, text);
    else log(text.replace(/\n$/, ''));
    if (opts.baseline && opts.writeBaseline) {
      const file = resolve(cwd, opts.baseline);
      const recorded = recordBaseline(report, loadBaseline(file, { allowMissing: true }));
      saveBaseline(file, recorded);
      warn(`baseline: recorded ${report.findings.length} finding${report.findings.length === 1 ? '' : 's'} in ${opts.baseline}`);
      return 0;
    }
    if (report.ignored) warn(`ignore: ${report.ignored} finding${report.ignored === 1 ? '' : 's'} matched ignore rules or inline comments`);
    if (report.baseline && report.baseline.suppressed > 0) {
      warn(`baseline: ${report.baseline.suppressed} known finding${report.baseline.suppressed === 1 ? '' : 's'} suppressed (${opts.baseline ?? 'baseline'})`);
    }
    if (opts.fix && opts.project) {
      // A machine-readable report on stdout must stay parseable, so the diff goes to the diagnostics stream.
      const diffOut = !opts.out && (opts.format === 'json' || opts.format === 'sarif' || opts.format === 'html' || opts.format === 'github' || opts.format === 'junit' || opts.format === 'codequality' || opts.format === 'csv' || opts.format === 'checkstyle') ? warn : log;
      fixProject(report, opts, diffOut, warn);
    }
    return exceedsThreshold(report, opts.failOn) ? 1 : 0;
  };
  try {
    if (!opts.watch) return await analyse();
    return await watchMode(opts, analyse, { cwd, warn, log, deps });
  } catch (e) {
    warn(`error: ${e instanceof Error || e instanceof BaselineError ? e.message : String(e)}`);
    return 2;
  }
}

/** Analyse once, then again after every change under the local packages and the project, until interrupted. */
async function watchMode(
  opts: CliOptions,
  analyse: () => Promise<number>,
  ctx: { cwd: string; warn: (m: string) => void; log: (m: string) => void; deps: WatchDeps },
): Promise<number> {
  const dirs = [opts.old, opts.new]
    .map((spec) => parseSpec(spec))
    .flatMap((p) => (p?.kind === 'path' ? [resolve(ctx.cwd, p.path)] : []));
  if (opts.project) dirs.push(resolve(ctx.cwd, opts.project));
  const controller = new AbortController();
  const signal = ctx.deps.signal ?? controller.signal;
  const onSigint = (): void => { controller.abort(); };
  if (!ctx.deps.signal) process.once('SIGINT', onSigint);
  const attempt = async (): Promise<void> => {
    try {
      await analyse();
    } catch (e) {
      ctx.warn(`error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  try {
    await attempt(); // a failing first run keeps watching: the package is probably mid-edit
    ctx.warn(`watching ${dirs.map((d) => relative(ctx.cwd, d) || '.').join(', ')} (Ctrl-C to stop)`);
    await watchDirs({
      dirs,
      signal,
      ignore: opts.out ? [resolve(ctx.cwd, opts.out)] : [],
      onChange: async (changed) => {
        ctx.warn(`change detected (${changed.length} file${changed.length === 1 ? '' : 's'}), re-running`);
        await attempt();
      },
      ...(ctx.deps.watch ? { watch: ctx.deps.watch } : {}),
      ...(ctx.deps.debounceMs !== undefined ? { debounceMs: ctx.deps.debounceMs } : {}),
    });
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
  return 0;
}

/** Print (and with `--write` apply) the codemods for the renamed exports in `report`. */
function fixProject(report: Report, opts: CliOptions, out: (m: string) => void, warn: (m: string) => void): void {
  const root = opts.project as string;
  const plan = planFixes(report, root, { minConfidence: opts.fixMinConfidence });
  for (const s of plan.skipped) warn(`warning: not rewritten: ${s}`);
  for (const f of plan.files) for (const n of f.notes) warn(`note: ${f.file}: ${n}`);
  if (plan.files.length === 0) {
    out('--fix: nothing to rewrite');
    return;
  }
  const edits = plan.files.reduce((n, f) => n + f.edits, 0);
  if (!opts.write) {
    out(renderPlan(plan).replace(/\n$/, ''));
    out(`--fix: ${edits} edit${edits === 1 ? '' : 's'} in ${plan.files.length} file${plan.files.length === 1 ? '' : 's'}; re-run with --write to apply`);
    return;
  }
  const { written, conflicts } = applyPlan(plan, root);
  for (const c of conflicts) warn(`warning: ${c} changed while planning, left untouched`);
  out(`--fix: rewrote ${written.length} file${written.length === 1 ? '' : 's'}${written.length ? `: ${written.join(', ')}` : ''}`);
}

export const INIT_USAGE = [
  'usage: blast-radius init [dir] [--workflow] [--force]',
  '  writes blast-radius.config.json into dir (default: the current directory)',
  '  --workflow  also write .github/workflows/blast-radius.yml (into dir, so run it at the repository root)',
  '  --force     overwrite files that already exist',
].join('\n');

/** `blast-radius init`: scaffold the config file (and workflow); returns the exit code. */
function initCommand(args: readonly string[], cwd: string, log: (m: string) => void, warn: (m: string) => void): number {
  let workflow = false;
  let force = false;
  const dirs: string[] = [];
  for (const a of args) {
    if (a === '--help' || a === '-h') {
      log(INIT_USAGE);
      return 0;
    }
    if (a === '--workflow') workflow = true;
    else if (a === '--force') force = true;
    else if (a.startsWith('-')) {
      warn(`error: unknown option ${a} for init\n${INIT_USAGE}`);
      return 2;
    } else dirs.push(a);
  }
  if (dirs.length > 1) {
    warn(`error: init takes at most one directory\n${INIT_USAGE}`);
    return 2;
  }
  const root = resolve(cwd, dirs[0] ?? '.');
  try {
    const { written, skipped } = init(root, { workflow, force });
    for (const f of written) log(`created ${f}`);
    for (const f of skipped) warn(`warning: ${f} already exists, left unchanged (use --force to overwrite)`);
    return 0;
  } catch (e) {
    warn(`error: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
}
