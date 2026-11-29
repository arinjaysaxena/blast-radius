import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MARKER, main, uploadSarif } from '../src/action/index.js';
import type { FetchLike } from '../src/action/index.js';
import { analyseBumps, renderBumps } from '../src/action/bumps.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir } from './cli-fixtures.js';
import { tmpDir, writeTree } from './helpers.js';

const lock = (version: string): string =>
  JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/lib': { version }, 'node_modules/chalk': { version: '4.1.2' }, 'node_modules/missing': { version: version === '1.0.0' ? '1.0.0' : '2.0.0' } } });
const manifest = (range: string): string => JSON.stringify({ dependencies: { lib: range, chalk: '^4.0.0' }, devDependencies: { missing: '*' } });

/** The state Dependabot leaves behind: head checkout bumps `lib` 1.0.0 → 2.0.0 (and a dev dependency we cannot fetch). */
function dependabotProject(): { dir: string; base: Record<string, string> } {
  const dir = tmpDir('br-dep-');
  writeTree(dir, {
    'package.json': manifest('^2.0.0'),
    'package-lock.json': lock('2.0.0'),
    'src/a.ts': "import { parse, gone } from 'lib';\nparse('x');\ngone();\n",
  });
  return { dir, base: { 'package.json': manifest('^1.0.0'), 'package-lock.json': lock('1.0.0') } };
}

const resolver = () =>
  mapResolver({ 'lib@1.0.0': pkgDir('lib', '1.0.0', OLD_DTS), 'lib@2.0.0': pkgDir('lib', '2.0.0', NEW_DTS) });

function env(dir: string, extra: Record<string, string> = {}): Record<string, string> {
  const ev = tmpDir('br-ev-');
  writeTree(ev, { 'event.json': JSON.stringify({ pull_request: { number: 9, base: { sha: 'b'.repeat(40) } } }) });
  return { INPUT_PROJECT: dir, INPUT_TOKEN: 'tok', GITHUB_REPOSITORY: 'acme/app', GITHUB_EVENT_PATH: `${ev}/event.json`, GITHUB_WORKSPACE: dir, ...extra };
}

describe('lockfile mode', () => {
  it('dry run renders one comment with a table row and a collapsible section per bump', async () => {
    const { dir, base } = dependabotProject();
    const lines: string[] = [];
    const code = await main(env(dir, { INPUT_DRY_RUN: 'true' }), { resolver: resolver(), readBase: (p) => base[p] ?? null, log: (m) => lines.push(m) });
    expect(code).toBe(0);
    const out = lines.find((l) => l.includes(MARKER)) ?? '';
    expect(out).toContain('2 dependency bumps analysed from `package-lock.json`; 1 with breaking changes.');
    expect(out).toContain('| `lib` | `1.0.0` → `2.0.0` | 2 breaking | 4 |');
    expect(out).toContain('| `missing` (dev) | `1.0.0` → `2.0.0` | not analysed | – |');
    expect(out).toContain('<details open>');
    expect(out).toContain('### Blast radius: `lib`');
    expect(out).toContain('Could not analyse this bump: no such package: missing@1.0.0');
    expect(out).not.toContain('chalk');
  });

  it('skips dev bumps with include-dev=false and fails the job on breaking changes', async () => {
    const { dir, base } = dependabotProject();
    const lines: string[] = [];
    const code = await main(env(dir, { INPUT_DRY_RUN: 'true', INPUT_INCLUDE_DEV: 'false', INPUT_FAIL_ON_BREAKING: 'true' }), { resolver: resolver(), readBase: (p) => base[p] ?? null, log: (m) => lines.push(m) });
    expect(code).toBe(1);
    expect(lines.join('\n')).not.toContain('missing');
  });

  it('writes SARIF with one categorised run per package', async () => {
    const { dir, base } = dependabotProject();
    const file = join(tmpDir('br-sarif-'), 'out.sarif');
    await main(env(dir, { INPUT_DRY_RUN: 'true', INPUT_INCLUDE_DEV: 'false', INPUT_SARIF_FILE: file }), { resolver: resolver(), readBase: (p) => base[p] ?? null, log: () => undefined });
    const doc = JSON.parse(readFileSync(file, 'utf8')) as { version: string; runs: { automationDetails: { id: string }; results: { locations: { physicalLocation: { artifactLocation: { uri: string } } }[] }[] }[] };
    expect(doc.version).toBe('2.1.0');
    expect(doc.runs.map((r) => r.automationDetails.id)).toEqual(['blast-radius/lib/']);
    expect(doc.runs[0]?.results[0]?.locations[0]?.physicalLocation.artifactLocation.uri).toBe('src/a.ts');
  });

  it('posts the comment and uploads gzipped SARIF to code scanning', async () => {
    const { dir, base } = dependabotProject();
    const calls: { method: string; path: string; body: Record<string, string> | null }[] = [];
    const fetchImpl: FetchLike = (url, init) => {
      calls.push({ method: init.method, path: url.replace('https://api.github.com', ''), body: init.body ? (JSON.parse(init.body) as Record<string, string>) : null });
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(init.method === 'GET' ? [] : {}) });
    };
    const e = env(dir, { INPUT_INCLUDE_DEV: 'false', INPUT_SARIF_UPLOAD: 'true', GITHUB_SHA: 'a'.repeat(40), GITHUB_REF: 'refs/pull/9/merge' });
    expect(await main(e, { fetchImpl, resolver: resolver(), readBase: (p) => base[p] ?? null, log: () => undefined })).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /repos/acme/app/issues/9/comments?per_page=100&page=1', 'POST /repos/acme/app/issues/9/comments', 'POST /repos/acme/app/code-scanning/sarifs']);
    const upload = calls[2]?.body;
    expect(upload?.['commit_sha']).toBe('a'.repeat(40));
    expect(upload?.['ref']).toBe('refs/pull/9/merge');
    const sarif = JSON.parse(gunzipSync(Buffer.from(upload?.['sarif'] ?? '', 'base64')).toString('utf8')) as { version: string };
    expect(sarif.version).toBe('2.1.0');
  });

  it('stays silent when no direct dependency changed and no comment exists, but refreshes an existing one', async () => {
    const dir = tmpDir('br-same-');
    writeTree(dir, { 'package.json': manifest('^1.0.0'), 'package-lock.json': lock('1.0.0') });
    const same = { 'package.json': manifest('^1.0.0'), 'package-lock.json': lock('1.0.0') };
    const run = async (existing: { id: number; body: string }[]) => {
      const calls: string[] = [];
      const fetchImpl: FetchLike = (url, init) => {
        calls.push(`${init.method} ${url.replace('https://api.github.com', '')}`);
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(init.method === 'GET' ? existing : {}) });
      };
      const code = await main(env(dir), { fetchImpl, resolver: resolver(), readBase: (p) => (p === 'package.json' || p === 'package-lock.json' ? same[p] : null), log: () => undefined });
      return { code, calls };
    };
    expect((await run([])).calls).toEqual(['GET /repos/acme/app/issues/9/comments?per_page=100&page=1']);
    expect((await run([{ id: 3, body: `${MARKER}\nstale` }])).calls.at(-1)).toBe('PATCH /repos/acme/app/issues/comments/3');
  });

  it('reports a clear error without a lockfile or when the base revision is unreadable', async () => {
    const dir = tmpDir('br-none-');
    writeTree(dir, { 'package.json': '{}' });
    await expect(analyseBumps({ project: dir, lockfile: '', readBase: () => null, resolver: resolver(), includeDev: true, warn: () => undefined })).rejects.toThrow(/no package-lock.json/);
    writeTree(dir, { 'package-lock.json': lock('1.0.0') });
    const none = await analyseBumps({ project: dir, lockfile: '', readBase: () => null, resolver: resolver(), includeDev: true, warn: () => undefined });
    expect(none.results).toEqual([]);
    expect(renderBumps(none)).toContain('No direct dependency versions changed');
    await expect(analyseBumps({ project: dir, lockfile: 'weird.lock', readBase: () => null, resolver: resolver(), includeDev: true, warn: () => undefined })).rejects.toThrow(/unsupported lockfile/);
  });
});

describe('uploadSarif', () => {
  it('surfaces upload failures', async () => {
    const fetchImpl: FetchLike = () => Promise.resolve({ ok: false, status: 403, json: () => Promise.resolve({}) });
    await expect(uploadSarif({ fetchImpl, env: {}, token: 't', repo: 'a/b', commitSha: 'x', ref: 'r', sarif: '{}' })).rejects.toThrow(/failed \(403\)/);
  });
});
