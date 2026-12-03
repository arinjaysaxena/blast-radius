// Merge `blast-radius.config.json` into the parsed command line: flags that were given always win.
import { resolve } from 'node:path';
import { configDir } from '../config/index.js';
import type { IgnoreRules, LoadedConfig } from '../config/index.js';
import type { CliOptions } from './args.js';

export interface Configured {
  opts: CliOptions;
  ignore: Partial<IgnoreRules> | null;
}

/** Flags that set each option; any of them on the command line keeps the config file from changing it. */
const FLAGS = {
  format: ['--format'],
  failOn: ['--fail-on', '--fail-on-breaking'],
  offline: ['--offline'],
  typesFallback: ['--no-types-fallback'],
  changelog: ['--no-changelog'],
  transitive: ['--no-transitive'],
  cache: ['--no-cache'],
  maxFiles: ['--max-files'],
  jobs: ['--jobs'],
  baseline: ['--baseline'],
} as const;

export function applyConfig(opts: CliOptions, loaded: LoadedConfig | null, warn: (m: string) => void): Configured {
  if (!loaded) return { opts, ignore: null };
  const c = loaded.config;
  const free = (key: keyof typeof FLAGS): boolean => !FLAGS[key].some((f) => opts.given.has(f));
  const next: CliOptions = { ...opts };
  if (c.format !== undefined && free('format')) next.format = c.format;
  if (c.failOn !== undefined && free('failOn')) next.failOn = c.failOn;
  if (c.offline !== undefined && free('offline')) next.offline = c.offline;
  if (c.typesFallback !== undefined && free('typesFallback')) next.noTypesFallback = !c.typesFallback;
  if (c.changelog !== undefined && free('changelog')) next.changelog = c.changelog;
  if (c.transitive !== undefined && free('transitive')) next.transitive = c.transitive;
  if (c.cache !== undefined && free('cache')) next.noCache = !c.cache;
  if (c.maxFiles !== undefined && free('maxFiles')) next.maxFiles = c.maxFiles;
  if (c.jobs !== undefined && free('jobs')) next.jobs = c.jobs;
  if (c.baseline !== undefined && free('baseline')) {
    if (next.project) next.baseline = resolve(configDir(loaded), c.baseline);
    else warn(`${loaded.file}: "baseline" is ignored without --project`);
  }
  const ig = c.ignore;
  const ignore = ig && ((ig.symbols?.length ?? 0) > 0 || (ig.files?.length ?? 0) > 0) ? ig : null;
  if (ignore && !next.project) warn(`${loaded.file}: "ignore" only applies to findings in --project`);
  return { opts: next, ignore };
}
