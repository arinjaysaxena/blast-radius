import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main, readInputs } from '../src/action/index.js';
import { loadBaseline, recordBaseline, saveBaseline } from '../src/baseline/index.js';
import { run } from '../src/cli/run.js';
import { breakingTotal } from '../src/report/index.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir, project } from './cli-fixtures.js';
import { tmpDir, writeTree } from './helpers.js';

const resolver = () => mapResolver({ old: pkgDir('lib', '1.0.0', OLD_DTS), new: pkgDir('lib', '2.0.0', NEW_DTS) });

function env(proj: string, extra: Record<string, string> = {}): Record<string, string> {
  const dir = tmpDir('br-ev-');
  writeTree(dir, { 'event.json': JSON.stringify({ pull_request: { number: 7 } }) });
  return { INPUT_OLD: 'old', INPUT_NEW: 'new', INPUT_PROJECT: proj, INPUT_TOKEN: 'tok', INPUT_DRY_RUN: 'true', GITHUB_REPOSITORY: 'acme/app', GITHUB_EVENT_PATH: `${dir}/event.json`, ...extra };
}

async function record(proj: string): Promise<string> {
  const { report } = await run({ old: 'old', new: 'new', project: proj, format: 'json' }, { resolver: resolver() });
  const file = join(tmpDir('br-bl-'), 'baseline.json');
  saveBaseline(file, recordBaseline(report));
  return file;
}

describe('action baseline input', () => {
  it('is read from INPUT_BASELINE', () => {
    expect(readInputs({ INPUT_BASELINE: ' .blast.json ' }).baseline).toBe('.blast.json');
    expect(readInputs({}).baseline).toBe('');
  });

  it('accepts known findings so fail-on-breaking passes and the comment says so', async () => {
    const proj = project();
    const file = await record(proj);
    const lines: string[] = [];
    const base = env(proj, { INPUT_FAIL_ON_BREAKING: 'true' });
    expect(await main(base, { resolver: resolver(), log: (m) => lines.push(m) })).toBe(1);

    lines.length = 0;
    const code = await main({ ...base, INPUT_BASELINE: file }, { resolver: resolver(), log: (m) => lines.push(m) });
    expect(code).toBe(0);
    const out = lines.join('\n');
    expect(out).toContain('known findings accepted by the baseline');
    expect(out).not.toContain('### Findings');
  });

  it('still fails on a finding the baseline does not cover', async () => {
    const proj = project();
    const file = await record(proj);
    writeTree(proj, { 'src/new.ts': "import { gone } from 'lib';\ngone();\n" });
    const lines: string[] = [];
    const code = await main(env(proj, { INPUT_FAIL_ON_BREAKING: 'true', INPUT_BASELINE: file }), { resolver: resolver(), log: (m) => lines.push(m) });
    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('src/new.ts');
  });

  it('reports a missing baseline file as an error', async () => {
    const lines: string[] = [];
    const code = await main(env(project(), { INPUT_BASELINE: join(tmpDir('br-bl-'), 'none.json') }), { resolver: resolver(), log: (m) => lines.push(m) });
    expect(code).toBe(2);
    expect(lines.join('\n')).toContain('baseline file not found');
  });
});

describe('breakingTotal with a baseline', () => {
  it('counts only breaking findings that are not accepted', async () => {
    const proj = project();
    const { report } = await run({ old: 'old', new: 'new', project: proj, format: 'json' }, { resolver: resolver() });
    expect(breakingTotal(report)).toBeGreaterThan(0);
    const file = await record(proj);
    const { report: accepted } = await run({ old: 'old', new: 'new', project: proj, format: 'json', baseline: loadBaseline(file) }, { resolver: resolver() });
    expect(accepted.summary.breaking).toBeGreaterThan(0);
    expect(breakingTotal(accepted)).toBe(0);
  });
});
