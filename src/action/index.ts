// GitHub Action entry: build the report and create or update a single sticky PR comment.
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { posix, relative, resolve, sep } from 'node:path';
import { loadBaseline } from '../baseline/index.js';
import { createDiffCache, createResolver, run } from '../cli/run.js';
import type { SpecResolver } from '../cli/run.js';
import { breakingTotal } from '../report/index.js';
import { writeOutputs, writeStepSummary } from './outputs.js';
import { analyseBumps, breakingCount, combinedSarif, gitBaseReader, renderBumps } from './bumps.js';
import type { BaseReader } from './bumps.js';

export const MARKER = '<!-- blast-radius-report -->';
const MAX_BODY = 60_000;
const MAX_COMMENT_PAGES = 10;

type Env = Readonly<Record<string, string | undefined>>;
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface ActionInputs {
  old: string;
  new: string;
  project: string;
  token: string;
  failOnBreaking: boolean;
  dryRun: boolean;
  /** Lockfile to diff, relative to the project; auto-detected when empty. */
  lockfile: string;
  /** Include devDependency bumps in lockfile mode. */
  includeDev: boolean;
  /** Upload SARIF to code scanning (needs `security-events: write`). */
  sarifUpload: boolean;
  /** Also write the SARIF document to this path. */
  sarifFile: string;
  /** Baseline file (see `--baseline`) listing findings to accept; empty for none. */
  baseline: string;
}

const truthy = (v: string): boolean => /^(1|true|yes)$/i.test(v);

/** Read action inputs from `INPUT_*` environment variables. */
export function readInputs(env: Env): ActionInputs {
  const get = (name: string): string => (env[`INPUT_${name.toUpperCase().replace(/-/g, '_')}`] ?? '').trim();
  const inputs: ActionInputs = {
    old: get('old'),
    new: get('new'),
    project: get('project') || '.',
    token: get('token') || env['GITHUB_TOKEN'] || '',
    failOnBreaking: truthy(get('fail-on-breaking')),
    dryRun: truthy(get('dry-run')),
    lockfile: get('lockfile'),
    includeDev: !/^(0|false|no)$/i.test(get('include-dev')),
    sarifUpload: truthy(get('sarif-upload')),
    sarifFile: get('sarif-file'),
    baseline: get('baseline'),
  };
  if (Boolean(inputs.old) !== Boolean(inputs.new)) throw new Error('inputs "old" and "new" must be given together (or both omitted to diff the lockfile)');
  return inputs;
}

/** Prefix the report with the sticky-comment marker and cap its size. */
export function commentBody(markdown: string): string {
  let text = markdown.trimEnd();
  if (text.length > MAX_BODY) {
    text = `${text.slice(0, MAX_BODY)}\n\n_Report truncated. Run blast-radius locally for the full list._`;
  }
  return `${MARKER}\n${text}\n`;
}

/** Pull request number from the event payload referenced by `GITHUB_EVENT_PATH`. */
export function pullNumber(env: Env): number {
  const path = env['GITHUB_EVENT_PATH'];
  if (!path) throw new Error('GITHUB_EVENT_PATH is not set; run this action on pull_request events');
  const event = JSON.parse(readFileSync(path, 'utf8')) as { pull_request?: { number?: number }; number?: number };
  const n = event.pull_request?.number ?? event.number;
  if (!n) throw new Error('this event is not a pull request');
  return n;
}

interface ApiContext {
  fetchImpl: FetchLike;
  env: Env;
  token: string;
}

async function api(ctx: ApiContext, method: string, path: string, body?: unknown): Promise<unknown> {
  const base = ctx.env['GITHUB_API_URL'] || 'https://api.github.com';
  const res = await ctx.fetchImpl(`${base}${path}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${ctx.token}`,
      'content-type': 'application/json',
      'user-agent': 'blast-radius',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`GitHub ${method} ${path} failed (${res.status})`);
  return res.json();
}

export interface UpsertArgs extends ApiContext {
  repo: string;
  number: number;
  body: string;
  /** When false, do nothing unless a marked comment already exists. */
  createIfMissing?: boolean;
}

/** Create the comment, or update the one carrying our marker. */
export async function upsertComment(args: UpsertArgs): Promise<'created' | 'updated' | 'skipped'> {
  const base = `/repos/${args.repo}/issues`;
  for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
    const list = (await api(args, 'GET', `${base}/${args.number}/comments?per_page=100&page=${page}`)) as {
      id: number;
      body?: string | null;
    }[];
    const mine = list.find((c) => c.body?.includes(MARKER));
    if (mine) {
      await api(args, 'PATCH', `${base}/comments/${mine.id}`, { body: args.body });
      return 'updated';
    }
    if (list.length < 100) break;
  }
  if (args.createIfMissing === false) return 'skipped';
  await api(args, 'POST', `${base}/${args.number}/comments`, { body: args.body });
  return 'created';
}

export interface UploadArgs extends ApiContext {
  repo: string;
  commitSha: string;
  ref: string;
  sarif: string;
}

/** Upload a SARIF document to GitHub code scanning (gzip + base64, as the API requires). */
export async function uploadSarif(args: UploadArgs): Promise<void> {
  await api(args, 'POST', `/repos/${args.repo}/code-scanning/sarifs`, {
    commit_sha: args.commitSha,
    ref: args.ref,
    sarif: gzipSync(Buffer.from(args.sarif, 'utf8')).toString('base64'),
    tool_name: 'blast-radius',
  });
}

export interface ActionDeps {
  fetchImpl?: FetchLike;
  resolver?: SpecResolver;
  log?: (message: string) => void;
  /** Reads a project file as of the pull request's base commit (lockfile mode); defaults to `git show`. */
  readBase?: BaseReader;
}

/** Base commit of the pull request from the event payload. */
export function baseSha(env: Env): string {
  const path = env['GITHUB_EVENT_PATH'];
  if (!path) throw new Error('GITHUB_EVENT_PATH is not set; run this action on pull_request events');
  const event = JSON.parse(readFileSync(path, 'utf8')) as { pull_request?: { base?: { sha?: string } } };
  const sha = event.pull_request?.base?.sha;
  if (!sha) throw new Error('the event payload has no pull_request.base.sha; lockfile mode needs a pull_request event');
  return sha;
}

/** Project directory relative to the workspace root with forward slashes, for SARIF locations. */
function sarifPrefix(env: Env, project: string): string {
  const root = env['GITHUB_WORKSPACE'] || process.cwd();
  const rel = relative(resolve(root), resolve(project));
  if (rel.startsWith('..')) return '';
  return rel.split(sep).join(posix.sep);
}

/** Run the action and return an exit code: 0 ok, 1 breaking changes with `fail-on-breaking`, 2 error. */
export async function main(env: Env = process.env, deps: ActionDeps = {}): Promise<number> {
  const log = deps.log ?? ((m: string) => { console.log(m); });
  try {
    const inputs = readInputs(env);
    const resolver = deps.resolver ?? createResolver({ env });
    const diffCache = deps.resolver ? undefined : createDiffCache({ env });
    const warn = (m: string): void => { log(`warning: ${m}`); };
    let body: string;
    let breaking: number;
    let sarif: object | null = null;
    let quiet = false;
    const baseline = inputs.baseline ? loadBaseline(resolve(inputs.baseline)) : null;
    if (inputs.old) {
      const { report, text } = await run({ old: inputs.old, new: inputs.new, project: inputs.project, format: 'md', baseline }, { resolver, diffCache, warn });
      body = commentBody(text);
      breaking = breakingTotal(report);
    } else {
      const readBase = deps.readBase ?? gitBaseReader(inputs.project, baseSha(env));
      const analysis = await analyseBumps({ project: inputs.project, lockfile: inputs.lockfile, readBase, resolver, includeDev: inputs.includeDev, baseline, warn, ...(diffCache ? { diffCache } : {}) });
      body = commentBody(renderBumps(analysis));
      breaking = breakingCount(analysis);
      sarif = combinedSarif(analysis, sarifPrefix(env, inputs.project));
      quiet = analysis.results.length === 0;
    }
    if (sarif && inputs.sarifFile) writeFileSync(inputs.sarifFile, `${JSON.stringify(sarif, null, 2)}\n`);
    // The job summary shows the report even when the comment cannot be posted (fork pull requests, dry runs).
    writeStepSummary(env, body.replace(`${MARKER}\n`, ''));
    let comment = 'none';
    if (inputs.dryRun) {
      log(body);
    } else {
      if (!inputs.token) throw new Error('no token: pass the "token" input or set GITHUB_TOKEN');
      const repo = env['GITHUB_REPOSITORY'];
      if (!repo) throw new Error('GITHUB_REPOSITORY is not set');
      const fetchImpl = deps.fetchImpl ?? ((url, init) => fetch(url, init));
      const ctx = { fetchImpl, env, token: inputs.token };
      const result = await upsertComment({ ...ctx, repo, number: pullNumber(env), body, createIfMissing: !quiet });
      comment = result;
      log(`comment ${result}`);
      if (sarif && inputs.sarifUpload) {
        const commitSha = env['GITHUB_SHA'];
        const ref = env['GITHUB_REF'];
        if (!commitSha || !ref) throw new Error('GITHUB_SHA and GITHUB_REF are required to upload SARIF');
        await uploadSarif({ ...ctx, repo, commitSha, ref, sarif: JSON.stringify(sarif) });
        log('sarif uploaded');
      }
    }
    writeOutputs(env, { breaking, comment });
    return inputs.failOnBreaking && breaking > 0 ? 1 : 0;
  } catch (e) {
    log(`error: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
}
