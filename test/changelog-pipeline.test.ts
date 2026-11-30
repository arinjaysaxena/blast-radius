import { describe, expect, it } from 'vitest';
import { parseArgs } from '../src/cli/args.js';
import { main } from '../src/cli/index.js';
import type { Report } from '../src/model/types.js';
import { mapResolver, pkgDir } from './cli-fixtures.js';

const OLD = 'export function parse(s: string): number;\nexport function gone(): void;\nexport const KEEP: number;\n';
const NEW = 'export function parse(s: string, strict: boolean): number;\nexport const KEEP: number;\n';
const LOG = '# Changes\n\n## 2.0.0\n\n- `parse` takes a required `strict` flag.\n- `gone` was removed.\n\n## 1.0.0\n\n- First release with `parse` and `gone`.\n';

async function analyse(args: string[], changelog: string | undefined): Promise<Report> {
  const out: string[] = [];
  const resolver = mapResolver({
    old: pkgDir('lib', '1.0.0', OLD),
    new: pkgDir('lib', '2.0.0', NEW, changelog === undefined ? {} : { 'CHANGELOG.md': changelog }),
  });
  await main(['old', 'new', '--format', 'json', ...args], { log: (m) => out.push(m), warn: () => undefined, resolver });
  return JSON.parse(out.join('\n')) as Report;
}

describe('changelog cross-reference in the pipeline', () => {
  it('attaches release notes from the new version to JSON changes', async () => {
    const report = await analyse([], LOG);
    const byName = Object.fromEntries(report.changes.map((c) => [c.name, c]));
    expect(byName.parse?.notes).toEqual([{ version: '2.0.0', text: '`parse` takes a required `strict` flag.' }]);
    expect(byName.gone?.notes?.map((n) => n.text)).toEqual(['`gone` was removed.']);
  });

  it('leaves changes without notes alone and does not fabricate a field', async () => {
    const report = await analyse([], '## 2.0.0\n\n- Unrelated.\n');
    expect(report.changes.every((c) => !('notes' in c))).toBe(true);
    const none = await analyse([], undefined);
    expect(none.changes.every((c) => !('notes' in c))).toBe(true);
  });

  it('--no-changelog disables the lookup', async () => {
    expect(parseArgs(['a', 'b']).changelog).toBe(true);
    expect(parseArgs(['a', 'b', '--no-changelog']).changelog).toBe(false);
    const report = await analyse(['--no-changelog'], LOG);
    expect(report.changes.every((c) => !('notes' in c))).toBe(true);
  });
});
