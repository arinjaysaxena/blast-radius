import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONFIG_FILE, parseConfig } from '../src/config/index.js';
import { main } from '../src/cli/index.js';
import { WORKFLOW_FILE, configTemplate, init, workflowTemplate } from '../src/init/index.js';
import { tmpDir } from './helpers.js';

async function cli(cwd: string, ...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { cwd, log: (m) => out.push(m), warn: (m) => err.push(m) });
  return { code, out, err };
}

describe('init templates', () => {
  it('writes a config that the parser accepts', () => {
    const cfg = parseConfig(configTemplate());
    expect(cfg.failOn).toBe('breaking');
    expect(cfg.ignore?.files).toContain('**/generated/**');
  });

  it('writes a workflow that runs the action on lockfile changes', () => {
    const wf = workflowTemplate();
    expect(wf).toContain('pull-requests: write');
    expect(wf).toContain('uses: arinjaysaxena/blast-radius@v1');
    for (const lock of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']) expect(wf).toContain(lock);
  });
});

describe('init', () => {
  it('creates the config and the workflow, and never clobbers without --force', () => {
    const dir = tmpDir('br-init-');
    const first = init(dir, { workflow: true, force: false });
    expect(first.written).toEqual([CONFIG_FILE, WORKFLOW_FILE]);
    expect(readFileSync(join(dir, CONFIG_FILE), 'utf8')).toBe(configTemplate());

    writeFileSync(join(dir, CONFIG_FILE), '{"failOn":"none"}\n');
    const second = init(dir, { workflow: true, force: false });
    expect(second).toEqual({ written: [], skipped: [CONFIG_FILE, WORKFLOW_FILE] });
    expect(readFileSync(join(dir, CONFIG_FILE), 'utf8')).toBe('{"failOn":"none"}\n');

    const third = init(dir, { workflow: false, force: true });
    expect(third.written).toEqual([CONFIG_FILE]);
    expect(readFileSync(join(dir, CONFIG_FILE), 'utf8')).toBe(configTemplate());
  });

  it('only writes the config without --workflow', () => {
    const dir = tmpDir('br-init-');
    init(dir, { workflow: false, force: false });
    expect(existsSync(join(dir, '.github'))).toBe(false);
  });
});

describe('blast-radius init', () => {
  it('scaffolds into the working directory or a named one', async () => {
    const dir = tmpDir('br-init-');
    const r = await cli(dir, 'init', '--workflow');
    expect(r).toMatchObject({ code: 0, out: [`created ${CONFIG_FILE}`, `created ${WORKFLOW_FILE}`], err: [] });

    const sub = join(dir, 'packages', 'app');
    const r2 = await cli(dir, 'init', sub);
    expect(r2.code).toBe(0);
    expect(existsSync(join(sub, CONFIG_FILE))).toBe(true);
  });

  it('warns about existing files and rejects bad usage', async () => {
    const dir = tmpDir('br-init-');
    await cli(dir, 'init');
    const again = await cli(dir, 'init');
    expect(again.code).toBe(0);
    expect(again.err[0]).toMatch(/already exists.*--force/);

    expect((await cli(dir, 'init', '--bogus')).code).toBe(2);
    expect((await cli(dir, 'init', 'a', 'b')).code).toBe(2);
    expect((await cli(dir, 'init', '--help')).out[0]).toContain('usage: blast-radius init');
  });
});
