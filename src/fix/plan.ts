// Turn a report into concrete file rewrites, show them as a diff, and apply them safely.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Report } from '../model/types.js';
import { unifiedDiff } from './diff.js';
import { renameInSource } from './rename.js';
import type { Rename } from './rename.js';

export interface FixOptions {
  /** Renames the rename detector is less sure of than this (0..1) are reported, not applied. Default 0.7. */
  minConfidence?: number;
}

export interface FileFix {
  /** Path as it appears in the report (relative to the project root, forward slashes). */
  file: string;
  before: string;
  after: string;
  edits: number;
  renames: Rename[];
  notes: string[];
}

export interface FixPlan {
  files: FileFix[];
  /** Renames that were not applied, with the reason. */
  skipped: string[];
}

export const DEFAULT_MIN_CONFIDENCE = 0.7;

/** The export renames of a report that are safe to apply mechanically, plus the ones that are not. */
export function selectRenames(report: Report, minConfidence = DEFAULT_MIN_CONFIDENCE): { renames: Rename[]; skipped: string[] } {
  const renames: Rename[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  for (const c of report.changes) {
    if (c.change !== 'renamed' || !c.renamedTo) continue;
    const from = c.name.includes('#') ? c.name.slice(c.name.indexOf('#') + 1) : c.name;
    if (from.includes('.')) {
      skipped.push(`${c.name} → ${c.renamedTo}: member renames are not rewritten automatically`);
    } else if (c.confidence !== undefined && c.confidence < minConfidence) {
      skipped.push(`${c.name} → ${c.renamedTo}: confidence ${c.confidence.toFixed(2)} is below ${minConfidence}`);
    } else if (!seen.has(from)) {
      seen.add(from);
      renames.push({ from, to: c.renamedTo });
    }
  }
  return { renames, skipped };
}

/**
 * Plan the rewrites for a report produced against `root`. Only files that the report lists as affected by a renamed
 * export are read; unreadable files are skipped with a note. Nothing is written.
 */
export function planFixes(report: Report, root: string, opts: FixOptions = {}): FixPlan {
  const { renames, skipped } = selectRenames(report, opts.minConfidence);
  const pkg = report.package;
  if (!pkg) return { files: [], skipped: [...skipped, ...(renames.length ? ['the package name is unknown, so imports cannot be matched'] : [])] };
  const names = new Set(renames.map((r) => r.from));
  const targets = [...new Set(report.findings.filter((f) => names.has(f.symbol)).map((f) => f.file))].sort();
  const files: FileFix[] = [];
  for (const file of targets) {
    let before: string;
    try {
      before = readFileSync(join(root, file), 'utf8');
    } catch (e) {
      skipped.push(`${file}: cannot read (${e instanceof Error ? e.message : String(e)})`);
      continue;
    }
    const out = renameInSource(file, before, pkg, renames);
    if (out.edits > 0) files.push({ file, before, after: out.text, edits: out.edits, renames: out.applied, notes: out.notes });
  }
  return { files, skipped };
}

/** The whole plan as one unified diff, files in report order. */
export function renderPlan(plan: FixPlan): string {
  return plan.files.map((f) => unifiedDiff(f.file, f.before, f.after)).join('');
}

/**
 * Write the planned files. A file that changed on disk since it was planned is left alone and returned in `conflicts`,
 * so a concurrent edit is never overwritten.
 */
export function applyPlan(plan: FixPlan, root: string): { written: string[]; conflicts: string[] } {
  const written: string[] = [];
  const conflicts: string[] = [];
  for (const f of plan.files) {
    const path = join(root, f.file);
    let current: string;
    try {
      current = readFileSync(path, 'utf8');
    } catch {
      conflicts.push(f.file);
      continue;
    }
    if (current !== f.before) {
      conflicts.push(f.file);
      continue;
    }
    writeFileSync(path, f.after);
    written.push(f.file);
  }
  return { written, conflicts };
}
