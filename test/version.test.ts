import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/index.js';
import { isVersionRequest, readVersion } from '../src/cli/version.js';
import { tmpDir } from './helpers.js';

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (m: string) => out.push(m), warn: (m: string) => err.push(m) };
}

describe('version', () => {
  it('reads the version of this package from a nested source directory', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string };
    expect(readVersion()).toBe(pkg.version);
  });

  it('skips package.json files of other packages and malformed ones', () => {
    const root = tmpDir('br-version-');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'blast-radius', version: '9.9.9' }));
    const other = join(root, 'node_modules', 'other');
    mkdirSync(join(other, 'lib'), { recursive: true });
    writeFileSync(join(other, 'package.json'), JSON.stringify({ name: 'other', version: '1.0.0' }));
    writeFileSync(join(other, 'lib', 'package.json'), '{ not json');
    expect(readVersion(join(other, 'lib'))).toBe('9.9.9');
  });

  it('recognises only a lone --version or -V', () => {
    expect(isVersionRequest(['--version'])).toBe(true);
    expect(isVersionRequest(['-V'])).toBe(true);
    expect(isVersionRequest(['--version', 'x'])).toBe(false);
    expect(isVersionRequest([])).toBe(false);
  });

  it('prints the version from the CLI and lists the flag in the usage', async () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string };
    for (const flag of ['--version', '-V']) {
      const c = capture();
      expect(await main([flag], c)).toBe(0);
      expect(c.out).toEqual([`blast-radius ${pkg.version}`]);
      expect(c.err).toEqual([]);
    }
    const help = capture();
    await main(['--help'], help);
    expect(help.out[0]).toContain('--version');
  });
});
