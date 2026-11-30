// Network required. Run with `npm run test:e2e`; the default `npm test` skips this directory.
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { createResolver, run } from '../../src/cli/index.js';
import { CASES } from './cases.js';

const cacheRoot = process.env['BLAST_E2E_CACHE'] ?? join(tmpdir(), 'blast-radius-e2e-cache');

describe.each(CASES)('$id', (c) => {
  it('reports the documented breaking changes', async () => {
    const started = Date.now();
    const { report } = await run(
      { old: c.old, new: c.new, project: null, format: 'json' },
      { resolver: createResolver({ cacheRoot }) },
    );
    const elapsed = Date.now() - started;

    for (const want of c.breaking) {
      const found = report.changes.find((x) => x.name === want.name);
      expect(found, `${want.name} should be in the report`).toBeDefined();
      expect(found).toMatchObject({ change: want.change, breaking: true });
      if (want.rule) expect(found?.rules).toContain(want.rule);
    }
    for (const name of c.added ?? []) {
      expect(report.changes.find((x) => x.name === name), `${name} should be reported as added`).toMatchObject({ change: 'added', breaking: false });
    }
    if (c.compatible) expect(report.summary.breaking).toBe(0);
    expect(elapsed).toBeLessThan(c.maxMs);
  });
});
