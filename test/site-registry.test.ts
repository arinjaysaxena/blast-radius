import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildSite } from '../scripts/site/build.js';
import type { CaseStudy } from '../scripts/site/cases.js';
import { STUDIES } from '../scripts/site/studies.js';
import { createResolver } from '../src/cli/index.js';
import { OLD_DTS, NEW_DTS, seedCache } from './cli-fixtures.js';
import { tmpDir, writeTree } from './helpers.js';
import { PackageCache } from '../src/registry/index.js';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

/** A cache holding two versions of `lib`, so a registry case study runs without any network. */
function seedTwoVersions(): PackageCache {
  const cache = seedCache('lib', '1.0.0', OLD_DTS);
  cache.store('lib', '2.0.0', 'sha512-test', (dir) => {
    writeTree(dir, { 'package.json': JSON.stringify({ name: 'lib', version: '2.0.0', types: 'index.d.ts' }), 'index.d.ts': NEW_DTS });
  });
  return cache;
}

const libStudy: CaseStudy = {
  id: 'lib-upgrade',
  title: 'A registry upgrade',
  summary: 'From the registry.',
  registry: true,
  old: 'lib@1.0.0',
  new: 'lib@2.0.0',
  project: 'test/fixtures/projects/ts-app',
  intro: 'Intro.',
  takeaways: 'Takeaways.',
};

describe('registry case studies', () => {
  it('are left out of the site unless the build asks for them', async () => {
    const { pages, cases } = await buildSite({ root: ROOT, outDir: tmpDir('br-site-'), studies: [libStudy, ...STUDIES] });
    expect(pages.filter((p) => p.startsWith('case-studies/')).some((p) => /commander|chalk|lib-upgrade/.test(p))).toBe(false);
    expect(cases.every((c) => !c.study.registry)).toBe(true);
  });

  it('are analysed through the resolver and keep their specs as written', async () => {
    const cache = seedTwoVersions();
    const resolver = createResolver({ offline: true, cacheRoot: cache.root, env: {}, cwd: tmpDir('br-cwd-') });
    const outDir = tmpDir('br-site-');
    const { cases } = await buildSite({ root: ROOT, outDir, studies: [libStudy], registry: true, resolver });
    expect(cases).toHaveLength(1);
    expect(cases[0]?.command).toBe('blast-radius lib@1.0.0 lib@2.0.0 --project test/fixtures/projects/ts-app');
    const html = readFileSync(join(outDir, 'case-studies/lib-upgrade.html'), 'utf8');
    expect(html).toContain('lib 1.0.0 → 2.0.0');
  });

  it('are defined for real upgrades whose fixture projects exist', () => {
    const real = STUDIES.filter((s) => s.registry);
    expect(real.map((s) => s.id)).toEqual(['commander-11-to-12', 'chalk-4-to-5']);
    for (const s of real) {
      expect(s.old).toMatch(/^[a-z-]+@\d+\.\d+\.\d+$/);
      expect(readFileSync(join(ROOT, s.project, 'package.json'), 'utf8')).toContain(s.old.split('@')[0] ?? '');
    }
  });
});
