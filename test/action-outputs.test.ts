import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MARKER, main } from '../src/action/index.js';
import type { FetchLike } from '../src/action/index.js';
import { writeOutputs, writeStepSummary } from '../src/action/outputs.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir, project } from './cli-fixtures.js';
import { tmpDir, writeTree } from './helpers.js';

describe('writeStepSummary', () => {
  it('appends to the summary file and reports when the runner gives none', () => {
    const dir = tmpDir('br-sum-');
    const file = join(dir, 'summary.md');
    writeFileSync(file, 'earlier step\n');
    expect(writeStepSummary({ GITHUB_STEP_SUMMARY: file }, '## report\n\n')).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('earlier step\n## report\n');
    expect(writeStepSummary({}, 'x')).toBe(false);
  });
});

describe('writeOutputs', () => {
  it('writes name=value lines and heredocs for multi-line values', () => {
    const file = join(tmpDir('br-out-'), 'out');
    expect(writeOutputs({ GITHUB_OUTPUT: file }, { breaking: 3, ok: false, note: 'a\nb=c' })).toBe(true);
    const lines = readFileSync(file, 'utf8').split('\n');
    expect(lines.slice(0, 2)).toEqual(['breaking=3', 'ok=false']);
    const m = /^note<<(ghadelimiter_[0-9a-f]{16})$/.exec(lines[2] ?? '');
    expect(m).not.toBeNull();
    expect(lines.slice(3, 5)).toEqual(['a', 'b=c']);
    expect(lines[5]).toBe(m?.[1]);
  });

  it('refuses names the runner would misparse and does nothing without a file', () => {
    expect(() => writeOutputs({ GITHUB_OUTPUT: join(tmpDir('br-out-'), 'o') }, { 'a=b': 1 })).toThrow(/invalid output name/);
    expect(writeOutputs({}, { a: 1 })).toBe(false);
  });
});

describe('action job summary and outputs', () => {
  const resolver = () => mapResolver({ old: pkgDir('lib', '1.0.0', OLD_DTS), new: pkgDir('lib', '2.0.0', NEW_DTS) });
  const setup = (extra: Record<string, string> = {}) => {
    const dir = tmpDir('br-act-');
    writeTree(dir, { 'event.json': JSON.stringify({ pull_request: { number: 7 } }) });
    const summary = join(dir, 'summary.md');
    const output = join(dir, 'output');
    const env = {
      INPUT_OLD: 'old', INPUT_NEW: 'new', INPUT_PROJECT: project(), INPUT_TOKEN: 'tok', GITHUB_REPOSITORY: 'acme/app',
      GITHUB_EVENT_PATH: join(dir, 'event.json'), GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output, ...extra,
    };
    return { env, summary, output };
  };
  const fetchImpl: FetchLike = (_url, init) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(init.method === 'GET' ? [] : {}) });

  it('writes the report without the comment marker and exposes the counts', async () => {
    const { env, summary, output } = setup();
    expect(await main(env, { fetchImpl, resolver: resolver(), log: () => undefined })).toBe(0);
    const text = readFileSync(summary, 'utf8');
    expect(text).not.toContain(MARKER);
    expect(text).toMatch(/lib/);
    const out = readFileSync(output, 'utf8');
    expect(out).toMatch(/^breaking=[1-9]\d*$/m);
    expect(out).toMatch(/^comment=created$/m);
  });

  it('still records the outputs when fail-on-breaking fails the job, and marks dry runs', async () => {
    const failing = setup({ INPUT_FAIL_ON_BREAKING: 'true' });
    expect(await main(failing.env, { fetchImpl, resolver: resolver(), log: () => undefined })).toBe(1);
    expect(readFileSync(failing.output, 'utf8')).toMatch(/^breaking=[1-9]/m);
    const dry = setup({ INPUT_DRY_RUN: 'true' });
    await main(dry.env, { fetchImpl, resolver: resolver(), log: () => undefined });
    expect(readFileSync(dry.output, 'utf8')).toMatch(/^comment=none$/m);
    expect(readFileSync(dry.summary, 'utf8').length).toBeGreaterThan(0);
  });

  it('declares both outputs in action.yml', () => {
    const yml = readFileSync(new URL('../action.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(yml).toContain('steps.analyse.outputs.breaking');
    expect(yml).toContain('steps.analyse.outputs.comment');
    expect(yml).toMatch(/- id: analyse\n\s+run: node/);
  });
});
