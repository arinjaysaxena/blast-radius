// The analysis pipeline shared by the CLI and the GitHub Action.
import { annotateChanges, readChangelog } from '../changelog/index.js';
import { DiffCache, diffPackagesCached } from '../diff/index.js';
import { loadPackage } from '../extract/index.js';
import type { Report } from '../model/types.js';
import { PackageCache, PackageResolver, RegistryClient, defaultCacheRoot, loadNpmConfig } from '../registry/index.js';
import type { ResolvedPackage } from '../registry/index.js';
import { buildReport, renderHtml, renderJson, renderMarkdown, renderSarif, renderText } from '../report/index.js';
import { checkUpgrade } from '../upgrade/index.js';
import { ProjectError, loadProject, resolveUsages, scanProject } from '../usage/index.js';
import type { LoadedProject } from '../usage/index.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OutputFormat } from './args.js';
import type { UpgradeResult } from '../upgrade/index.js';
import { analyseWorkspaces } from './workspaces.js';
import type { Usage } from './workspaces.js';

export interface SpecResolver {
  resolve(spec: string): Promise<ResolvedPackage>;
}

export interface RunOptions {
  old: string;
  new: string;
  project: string | null;
  format: OutputFormat;
  maxFiles?: number | null;
  /** Attach matching release-note paragraphs from the package changelog (default true). */
  changelog?: boolean;
  /** ANSI colour for the `text` format. */
  color?: boolean;
  /** Project directory relative to the repository root, used for SARIF paths. */
  sarifPrefix?: string;
}

export interface RunDeps {
  resolver: SpecResolver;
  /** Receives non-fatal notices (skipped files, `@types` fallback). */
  warn?: (message: string) => void;
  /** Reuses the diff of two package versions already analysed; omit to always recompute. */
  diffCache?: DiffCache;
}

export interface RunResult {
  report: Report;
  text: string;
}

export interface ResolverConfig {
  cwd?: string;
  env?: Readonly<Record<string, string | undefined>>;
  offline?: boolean;
  noTypesFallback?: boolean;
  /** Override the cache directory (defaults to the platform cache location). */
  cacheRoot?: string;
}

/** The on-disk diff cache next to the package cache, or undefined when caching is disabled. */
export function createDiffCache(cfg: Pick<ResolverConfig, 'env' | 'cacheRoot'> & { disabled?: boolean } = {}): DiffCache | undefined {
  if (cfg.disabled) return undefined;
  return new DiffCache(cfg.cacheRoot ?? defaultCacheRoot(cfg.env ?? process.env));
}

/** Build the production resolver: `.npmrc`-aware registry client plus the on-disk package cache. */
export function createResolver(cfg: ResolverConfig = {}): PackageResolver {
  const env = cfg.env ?? process.env;
  const cwd = cfg.cwd ?? process.cwd();
  const config = loadNpmConfig({ env, cwd });
  return new PackageResolver({
    client: new RegistryClient({ config }),
    cache: new PackageCache(cfg.cacheRoot ?? defaultCacheRoot(env)),
    offline: cfg.offline ?? false,
    typesFallback: !(cfg.noTypesFallback ?? false),
    cwd,
  });
}

const noticeFor = (p: ResolvedPackage): string | null =>
  p.typesVersion ? `${p.label}: no bundled types, using @types ${p.typesVersion}` : null;

/**
 * Call sites of `name` in the project plus the semantic upgrade check. The sites are resolved through the type
 * checker against the old version (so the package need not be installed); a project that cannot be loaded, or one
 * with no checker-resolvable usage, falls back to a syntactic scan of import statements.
 */
function analyseProject(opts: RunOptions, name: string, dirs: { oldDir: string; newDir: string }, warn: (msg: string) => void): Usage {
  const project = opts.project;
  if (!project) return { sites: [], upgrade: null };
  const scan = analyseWorkspaces(project, name, (dir) => analyseDirectory({ ...opts, project: dir }, name, dirs, warn));
  if (scan) {
    if (!scan.analysed.length) warn(`no workspace of ${project} depends on ${name}`);
    return scan.usage;
  }
  return analyseDirectory(opts, name, dirs, warn);
}

/** Analyse one project directory (a plain package or a single workspace). */
function analyseDirectory(opts: RunOptions, name: string, dirs: { oldDir: string; newDir: string }, warn: (msg: string) => void): Usage {
  const project = opts.project;
  if (!project) return { sites: [], upgrade: null };
  const skipped = new Set<string>();
  const onSkip = (f: string): void => {
    if (!skipped.has(f)) warn(`skipped ${f} (file too large)`);
    skipped.add(f);
  };
  const limit = opts.maxFiles ? { maxFiles: opts.maxFiles } : {};
  let loaded: LoadedProject | null = null;
  try {
    loaded = loadProject(project, limit);
  } catch (err) {
    if (!(err instanceof ProjectError)) throw err;
    warn(`${err.message}; falling back to a syntactic scan`);
  }
  let upgrade: UpgradeResult | null = null;
  if (loaded) {
    try {
      upgrade = checkUpgrade(loaded, { pkg: name, ...dirs, resolve: { onSkip } });
    } catch (err) {
      warn(`upgrade type-check failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    const sites = upgrade?.sites.length ? upgrade.sites : resolveUsages(loaded, name, { onSkip, packageDirs: [dirs.oldDir] });
    if (sites.length) return { sites, upgrade };
  }
  return { sites: scanProject(project, name, { ...limit, onSkip }), upgrade };
}

/** Resolve both versions, diff their public APIs, scan the project and render the report. */
export async function run(opts: RunOptions, { resolver, warn = () => undefined, diffCache }: RunDeps): Promise<RunResult> {
  const [a, b] = await Promise.all([resolver.resolve(opts.old), resolver.resolve(opts.new)]);
  for (const p of [a, b]) {
    const notice = noticeFor(p);
    if (notice) warn(notice);
  }
  const oldPkg = loadPackage(a.dir);
  const newPkg = loadPackage(b.dir);
  const diffed = diffPackagesCached(oldPkg, newPkg, diffCache).changes;
  const entries = opts.changelog === false || !oldPkg.version || !newPkg.version
    ? diffed
    : annotateChanges(diffed, readChangelog(b.dir) ?? readChangelog(a.dir), oldPkg.version, newPkg.version).changes;
  const name = newPkg.name ?? oldPkg.name;
  const { sites, upgrade } = opts.project && name ? analyseProject(opts, name, { oldDir: a.dir, newDir: b.dir }, warn) : { sites: [], upgrade: null };
  const report = buildReport(entries, sites, {
    pkg: name,
    oldLabel: oldPkg.version ?? a.label,
    newLabel: newPkg.version ?? b.label,
    scanned: Boolean(opts.project),
    upgrade,
  });
  return { report, text: render(report, opts) };
}

function render(report: Report, opts: RunOptions): string {
  if (opts.format === 'json') return renderJson(report);
  if (opts.format === 'md') return renderMarkdown(report);
  if (opts.format === 'sarif') return renderSarif(report, { uriPrefix: opts.sarifPrefix ?? '' });
  const root = opts.project;
  const source = root
    ? (file: string): string | undefined => {
        try {
          return readFileSync(join(root, file), 'utf8');
        } catch {
          return undefined;
        }
      }
    : undefined;
  if (opts.format === 'html') return renderHtml(report, source ? { source } : {});
  return renderText(report, { color: opts.color ?? false, ...(source ? { source } : {}) });
}
