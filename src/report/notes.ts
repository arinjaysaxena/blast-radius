// Release-note excerpts that accompany API changes, shared by the human-readable renderers.
import type { ApiChange, ChangelogNote, Report } from '../model/types.js';

/** Maximum changes with release notes listed in one report. */
export const MAX_NOTED_CHANGES = 15;

export interface NotedChange {
  change: ApiChange;
  notes: ChangelogNote[];
}

/** Changes that carry release notes, breaking ones first, otherwise in report order. */
export function notedChanges(report: Pick<Report, 'changes'>): { shown: NotedChange[]; hidden: number } {
  const all: NotedChange[] = report.changes.flatMap((change) => (change.notes?.length ? [{ change, notes: change.notes }] : []));
  const ordered = [...all.filter((n) => n.change.breaking), ...all.filter((n) => !n.change.breaking)];
  return { shown: ordered.slice(0, MAX_NOTED_CHANGES), hidden: Math.max(0, ordered.length - MAX_NOTED_CHANGES) };
}

/** `2.0.0 (Breaking changes)` or just the version. */
export const noteSource = (n: ChangelogNote): string => (n.heading ? `${n.version}, ${n.heading}` : n.version);
