export { unifiedDiff } from './diff.js';
export { applyEdits, renameInSource } from './rename.js';
export type { Rename, RenameResult, TextEdit } from './rename.js';
export { DEFAULT_MIN_CONFIDENCE, applyPlan, planFixes, renderPlan, selectRenames } from './plan.js';
export type { FileFix, FixOptions, FixPlan } from './plan.js';
