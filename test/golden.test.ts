import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RULES } from '../src/diff/index.js';
import type { Report } from '../src/model/types.js';
import { run } from '../src/cli/run.js';
import { mapResolver } from './cli-fixtures.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, 'fixtures');
const pkg = (version: string): string => join(fixtures, 'packages', 'kit', version);

/** Set UPDATE_GOLDEN=1 to rewrite the expected reports after an intentional change. */
const UPDATE = process.env['UPDATE_GOLDEN'] === '1';

const SCENARIOS = [
  { name: 'api-only', project: null },
  { name: 'ts-app', project: 'ts-app' },
  { name: 'plain-js', project: 'plain-js' },
  { name: 'pnpm-monorepo', project: 'pnpm-monorepo' },
] as const;

async function analyse(project: string | null): Promise<Report> {
  const resolver = mapResolver({ old: pkg('1.0.0'), new: pkg('2.0.0') });
  const { report } = await run(
    { old: 'old', new: 'new', project: project ? join(fixtures, 'projects', project) : null, format: 'json' },
    { resolver },
  );
  return report;
}

/** Stable text for comparison: sorted keys are not needed because the renderer already has a fixed order. */
const serialise = (report: Report): string => `${JSON.stringify(report, null, 2)}\n`;

describe('golden reports', () => {
  for (const scenario of SCENARIOS) {
    it(scenario.name, async () => {
      const file = join(fixtures, 'golden', `${scenario.name}.json`);
      const actual = serialise(await analyse(scenario.project));
      if (UPDATE || !existsSync(file)) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, actual);
      }
      expect(actual).toBe(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
    });
  }

  it('the api-only golden exercises every rule in the compatibility table', async () => {
    const report = await analyse(null);
    const fired = new Set(report.changes.flatMap((c) => c.rules ?? []));
    expect([...fired].sort()).toEqual([...RULES].sort());
  });

  it('the semantic engine proves a real type error introduced by the upgrade in the TypeScript fixture', async () => {
    const report = await analyse('ts-app');
    const proven = report.findings.filter((f) => f.engines.includes('semantic') && f.semantic);
    expect(proven.map((f) => `${f.file}:${f.line} TS${f.semantic?.code}`)).toContain('src/main.ts:11 TS2554');
    expect(report.summary.confirmed).toBe(proven.length);
    // Calls that remain compatible are never reported.
    expect(report.findings.map((f) => f.symbol)).not.toContain('fine');
  });

  it('the pnpm monorepo fixture is analysed per workspace with repository-relative paths', async () => {
    const report = await analyse('pnpm-monorepo');
    const files = new Set(report.findings.map((f) => f.file));
    expect(files).toEqual(new Set(['packages/app/src/index.ts']));
    expect(report.semantic?.filesChecked).toBeGreaterThan(0);
  });

  it('the plain JavaScript fixture reports call sites without a project config', async () => {
    const report = await analyse('plain-js');
    expect(existsSync(join(fixtures, 'projects', 'plain-js', 'tsconfig.json'))).toBe(false);
    expect(new Set(report.findings.map((f) => f.file))).toEqual(new Set(['src/index.js']));
    expect(report.findings.map((f) => f.symbol)).toEqual(expect.arrayContaining(['addsRequired', 'dropsParam']));
  });
});
