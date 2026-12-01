// Monorepo analysis: scan every workspace that depends on the package and merge the results into one usage.
import type { CallSite } from '../model/types.js';
import type { SemanticFinding, UpgradeResult } from '../upgrade/index.js';
import { mapLimit } from './pool.js';
import { discoverWorkspaces, workspacePath, workspacesUsing } from '../usage/index.js';

/** The call sites and the semantic result for one scanned project (or the merge of several). */
export interface Usage {
  sites: CallSite[];
  upgrade: UpgradeResult | null;
}

/** Analyses one project directory; paths in the result are relative to that directory. */
export type ProjectAnalyser = (projectDir: string) => Usage | Promise<Usage>;

/** `prefix/file` for a workspace, or `file` for the repository root (`.`). */
export const withPrefix = (prefix: string, file: string): string => (prefix === '.' || prefix === '' ? file : `${prefix}/${file}`);

function prefixSite(prefix: string, s: CallSite): CallSite {
  return { ...s, file: withPrefix(prefix, s.file) };
}

function prefixFinding(prefix: string, f: SemanticFinding): SemanticFinding {
  return { ...f, file: withPrefix(prefix, f.file), site: prefixSite(prefix, f.site) };
}

/** Re-root a usage found in a workspace so its paths are relative to the monorepo root. */
export function prefixUsage(prefix: string, usage: Usage): Usage {
  if (prefix === '.' || prefix === '') return usage;
  return {
    sites: usage.sites.map((s) => prefixSite(prefix, s)),
    upgrade: usage.upgrade && {
      ...usage.upgrade,
      sites: usage.upgrade.sites.map((s) => prefixSite(prefix, s)),
      findings: usage.upgrade.findings.map((f) => prefixFinding(prefix, f)),
    },
  };
}

/** Concatenate usages from several workspaces; the semantic result exists when any workspace produced one. */
export function mergeUsages(usages: readonly Usage[]): Usage {
  const upgrades = usages.map((u) => u.upgrade).filter((u): u is UpgradeResult => u !== null);
  return {
    sites: usages.flatMap((u) => u.sites),
    upgrade: upgrades.length
      ? {
          findings: upgrades.flatMap((u) => u.findings),
          filesChecked: upgrades.reduce((n, u) => n + u.filesChecked, 0),
          unrelated: upgrades.reduce((n, u) => n + u.unrelated, 0),
          sites: upgrades.flatMap((u) => u.sites),
        }
      : null,
  };
}

export interface WorkspaceScan {
  /** Workspace directories (relative to the root) that were analysed, in order. */
  analysed: string[];
  usage: Usage;
}

/**
 * Analyse every workspace of the repository at `root` that lists `pkg` as a dependency. Returns null when `root`
 * declares no workspaces, so the caller falls back to treating `root` as one project. Up to `jobs` workspaces are
 * analysed at once (pass an analyser that runs off the main thread to benefit); the merged order never depends on it.
 */
export async function analyseWorkspaces(root: string, pkg: string, analyse: ProjectAnalyser, jobs = 1): Promise<WorkspaceScan | null> {
  const layout = discoverWorkspaces(root);
  if (layout.manager === 'none') return null;
  const users = workspacesUsing(layout, pkg);
  const usages = await mapLimit(users, jobs, async (w) => prefixUsage(workspacePath(layout, w), await analyse(w.dir)));
  return { analysed: users.map((w) => workspacePath(layout, w)), usage: mergeUsages(usages) };
}
