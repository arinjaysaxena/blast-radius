import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { run } from '../src/cli/run.js';
import { findWorkerScript, runInWorker } from '../src/cli/worker-client.js';
import { mapResolver } from './cli-fixtures.js';
import { tmpDir, writeTree } from './helpers.js';

const here = dirname(fileURLToPath(import.meta.url));
const kit = (v: string): string => join(here, 'fixtures', 'packages', 'kit', v);
// Inside the repository so the worker resolves `typescript` from the project's node_modules.
const outDir = resolve(here, '..', 'node_modules', '.cache', 'blast-radius-tests');
const script = join(outDir, 'worker.js');

const monorepo = (): string => {
  const root = tmpDir('br-par-');
  const files: Record<string, string> = { 'package.json': JSON.stringify({ name: 'root', workspaces: ['packages/*'] }) };
  for (const n of ['a', 'b', 'c']) {
    files[`packages/${n}/package.json`] = JSON.stringify({ name: `@m/${n}`, dependencies: { kit: '^1.0.0' } });
    files[`packages/${n}/src/index.ts`] = `import { dropsParam } from 'kit';\ndropsParam('${n}', 2);\n`;
  }
  writeTree(root, files);
  return root;
};

describe('worker threads', () => {
  beforeAll(() => {
    mkdirSync(outDir, { recursive: true });
    buildSync({ entryPoints: [join(here, '..', 'src', 'cli', 'worker.ts')], outfile: script, bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent' });
  }, 60_000);

  it('finds a built worker next to a module and nothing next to sources', () => {
    expect(findWorkerScript(pathToFileURL(join(outDir, 'index.js')).href)).toBe(script);
    expect(findWorkerScript(import.meta.url)).toBeNull();
    expect(findWorkerScript('not a url')).toBeNull();
  });

  it('rejects with the error a worker throws', async () => {
    await expect(runInWorker(script, { opts: { old: 'x', new: 'y', project: join(outDir, 'missing'), format: 'json' }, name: 'kit', dirs: { oldDir: kit('1.0.0'), newDir: kit('2.0.0') } })).rejects.toThrow(/missing/);
  }, 30_000);

  it('produces the same report with threads as without', async () => {
    const root = monorepo();
    const resolver = (): ReturnType<typeof mapResolver> => mapResolver({ old: kit('1.0.0'), new: kit('2.0.0') });
    const opts = { old: 'old', new: 'new', project: root, format: 'json' as const };
    const sequential = await run({ ...opts, jobs: 1 }, { resolver: resolver(), workerScript: null });
    const parallel = await run({ ...opts, jobs: 3 }, { resolver: resolver(), workerScript: script });
    expect(new Set(parallel.report.findings.map((f) => f.file))).toEqual(new Set(['packages/a/src/index.ts', 'packages/b/src/index.ts', 'packages/c/src/index.ts']));
    expect(parallel.report).toEqual(sequential.report);
  }, 120_000);
});
