import { resolve } from 'node:path';
import { main } from '../../src/cli/index.js';
import type { PackageResolver } from '../../src/registry/index.js';

export interface CaseStudy {
  id: string;
  title: string;
  /** One-paragraph Markdown summary shown on the index. */
  summary: string;
  /** Markdown before the report: the setup and what to look for. */
  intro: string;
  /** Markdown after the report: what it shows. */
  takeaways: string;
  /**
   * Fetched from the npm registry: `old` and `new` are specs such as `commander@11.1.0`, the build needs the network (or a warm
   * cache) and these studies are only built with `registry: true`. Otherwise they are directories relative to the repository root.
   */
  registry?: boolean;
  /** Package directories (or registry specs) and the project directory, relative to the repository root. */
  old: string;
  new: string;
  project: string;
  /** Extra CLI flags, shown in the command line and passed through (for example `--fix`). */
  args?: string[];
}

export interface CaseResult {
  study: CaseStudy;
  command: string;
  /** The terminal report without colour. */
  output: string;
  exitCode: number;
}

/**
 * Run one case study through the real CLI without touching the diff cache. Repository studies run offline; registry studies
 * resolve their specs through `resolver` (or the default registry client and cache).
 */
export async function runCase(study: CaseStudy, root: string, resolver?: PackageResolver): Promise<CaseResult> {
  const abs = (p: string): string => resolve(root, p);
  const pkg = (p: string): string => (study.registry ? p : abs(p));
  const argv = [pkg(study.old), pkg(study.new), '--project', abs(study.project), '--no-color', ...(study.registry ? [] : ['--offline']), '--no-cache', ...(study.args ?? [])];
  const out: string[] = [];
  const err: string[] = [];
  const exitCode = await main(argv, { cwd: root, log: (m) => out.push(m), warn: (m) => err.push(m), isTTY: false, env: {}, ...(resolver ? { resolver } : {}) });
  if (exitCode === 2) throw new Error(`case study ${study.id} failed: ${err.join('\n')}`);
  const command = `blast-radius ${study.old} ${study.new} --project ${study.project}${(study.args ?? []).map((a) => ` ${a}`).join('')}`;
  return { study, command, output: out.join('\n').trimEnd(), exitCode };
}
