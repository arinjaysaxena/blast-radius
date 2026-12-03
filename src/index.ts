export type * from './model/types.js';
export { diffApi, summarize } from './diff/index.js';
export { mapChangesToSites, scanProject, scanSource } from './usage/index.js';
export { buildReport, renderJson, renderMarkdown } from './report/index.js';
export { BaselineError, applyBaseline, loadBaseline, parseBaseline, recordBaseline, saveBaseline } from './baseline/index.js';
export type { Baseline, BaselineEntry, BaselineResult } from './baseline/index.js';
export { CONFIG_FILE, ConfigError, applyIgnore, globToRegExp, loadConfig, parseConfig } from './config/index.js';
export type { FileConfig, IgnoreResult, IgnoreRules, LoadedConfig } from './config/index.js';
