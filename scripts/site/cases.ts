import { resolve } from 'node:path';
import { main } from '../../src/cli/index.js';

export interface CaseStudy {
  id: string;
  title: string;
  /** One-paragraph Markdown summary shown on the index. */
  summary: string;
  /** Markdown before the report: the setup and what to look for. */
  intro: string;
  /** Markdown after the report: what it shows. */
  takeaways: string;
  /** Package directories and the project, relative to the repository root. */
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

/** Run one case study through the real CLI, offline and without touching the diff cache. */
export async function runCase(study: CaseStudy, root: string): Promise<CaseResult> {
  const abs = (p: string): string => resolve(root, p);
  const argv = [abs(study.old), abs(study.new), '--project', abs(study.project), '--no-color', '--offline', '--no-cache', ...(study.args ?? [])];
  const out: string[] = [];
  const err: string[] = [];
  const exitCode = await main(argv, { cwd: root, log: (m) => out.push(m), warn: (m) => err.push(m), isTTY: false, env: {} });
  if (exitCode === 2) throw new Error(`case study ${study.id} failed: ${err.join('\n')}`);
  const command = `blast-radius ${study.old} ${study.new} --project ${study.project}${(study.args ?? []).map((a) => ` ${a}`).join('')}`;
  return { study, command, output: out.join('\n').trimEnd(), exitCode };
}
