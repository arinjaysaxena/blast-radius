// The analysis pipeline shared by the CLI and the GitHub Action.
import { diffApi } from '../diff/index.js';
import { extractPackage } from '../extract/index.js';
import type { Report } from '../model/types.js';
import { PackageCache, PackageResolver, RegistryClient, defaultCacheRoot, loadNpmConfig } from '../registry/index.js';
import type { ResolvedPackage } from '../registry/index.js';
import { buildReport, renderJson, renderMarkdown } from '../report/index.js';
import { ProjectError, loadProject, resolveUsages, scanProject } from '../usage/index.js';
import type { CallSite } from '../model/types.js';
import type { OutputFormat } from './args.js';

export interface SpecResolver {
  resolve(spec: string): Promise<ResolvedPackage>;
}

export interface RunOptions {
  old: string;
  new: string;
  project: string | null;
  format: OutputFormat;
  maxFiles?: number | null;
}

export interface RunDeps {
  resolver: SpecResolver;
  /** Receives non-fatal notices (skipped files, `@types` fallback). */
  warn?: (message: string) => void;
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
 * Call sites of `name` in the project: resolved through the type checker when the package is installed
 * there, otherwise found syntactically from import statements.
 */
function findSites(opts: RunOptions, name: string, warn: (msg: string) => void): CallSite[] {
  const project = opts.project;
  if (!project) return [];
  const skipped = new Set<string>();
  const onSkip = (f: string): void => {
    if (!skipped.has(f)) warn(`skipped ${f} (file too large)`);
    skipped.add(f);
  };
  const limit = opts.maxFiles ? { maxFiles: opts.maxFiles } : {};
  try {
    const resolved = resolveUsages(loadProject(project, limit), name, { onSkip });
    if (resolved.length) return resolved;
  } catch (err) {
    if (!(err instanceof ProjectError)) throw err;
    warn(`${err.message}; falling back to a syntactic scan`);
  }
  return scanProject(project, name, { ...limit, onSkip });
}

/** Resolve both versions, diff their public APIs, scan the project and render the report. */
export async function run(opts: RunOptions, { resolver, warn = () => undefined }: RunDeps): Promise<RunResult> {
  const [a, b] = await Promise.all([resolver.resolve(opts.old), resolver.resolve(opts.new)]);
  for (const p of [a, b]) {
    const notice = noticeFor(p);
    if (notice) warn(notice);
  }
  const oldPkg = extractPackage(a.dir);
  const newPkg = extractPackage(b.dir);
  const entries = diffApi(oldPkg.api, newPkg.api);
  const name = newPkg.name ?? oldPkg.name;
  const sites = opts.project && name ? findSites(opts, name, warn) : [];
  const report = buildReport(entries, sites, {
    pkg: name,
    oldLabel: oldPkg.version ?? a.label,
    newLabel: newPkg.version ?? b.label,
    scanned: Boolean(opts.project),
  });
  return { report, text: opts.format === 'json' ? renderJson(report) : renderMarkdown(report) };
}
