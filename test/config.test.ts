import { readFileSync, writeFileSync } from 'node:fs';
import AjvModule from 'ajv';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, applyIgnore, globToRegExp, loadConfig, parseConfig } from '../src/config/index.js';
import { main, parseArgs } from '../src/cli/index.js';
import type { Finding, Report } from '../src/model/types.js';
import { exceedsThreshold } from '../src/report/index.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir } from './cli-fixtures.js';
import { tmpDir, writeTree } from './helpers.js';

const finding = (file: string, path: string, over: Partial<Finding> = {}): Finding => ({
  id: `${file}:${path}`, severity: 'breaking', symbol: path.split('.')[0] ?? path, path, file, line: 1, column: 1, engines: ['structural'], ...over,
});

function report(findings: Finding[]): Report {
  return {
    schemaVersion: 1, package: 'lib', from: '1.0.0', to: '2.0.0', scanned: true,
    summary: { total: 1, breaking: 1, added: 0, removed: 1, renamed: 0, changed: 0, impactedSymbols: 1, callSites: findings.length, findings: findings.length, confirmed: findings.filter((f) => f.engines.includes('semantic')).length },
    changes: [], impacted: [], untouched: [], findings, semantic: null,
  };
}

describe('globToRegExp', () => {
  it('treats * as one path segment and ** as any depth', () => {
    const g = globToRegExp('src/*/x.ts');
    expect(g.test('src/a/x.ts')).toBe(true);
    expect(g.test('src/a/b/x.ts')).toBe(false);
    const d = globToRegExp('**/*.test.ts');
    expect(d.test('a.test.ts')).toBe(true);
    expect(d.test('src/deep/a.test.ts')).toBe(true);
    expect(d.test('src/a.ts')).toBe(false);
    expect(globToRegExp('src/**').test('src/a/b.ts')).toBe(true);
  });

  it('supports ? and brace alternation and escapes regex characters', () => {
    expect(globToRegExp('a?.{ts,tsx}').test('ab.tsx')).toBe(true);
    expect(globToRegExp('a?.{ts,tsx}').test('ab.js')).toBe(false);
    expect(globToRegExp('file(1).ts').test('file(1).ts')).toBe(true);
    expect(globToRegExp('a.ts').test('aXts')).toBe(false);
  });

  it('matches member paths with dots as separators', () => {
    const g = globToRegExp('ZodError.*', '.');
    expect(g.test('ZodError.errors')).toBe(true);
    expect(g.test('ZodError.a.b')).toBe(false);
    expect(globToRegExp('ZodError.**', '.').test('ZodError.a.b')).toBe(true);
    expect(globToRegExp('legacy*', '.').test('legacyParse')).toBe(true);
    expect(globToRegExp('legacy*', '.').test('legacy.inner')).toBe(false);
  });
});

describe('parseConfig', () => {
  it('accepts every documented option', () => {
    const c = parseConfig(JSON.stringify({
      format: 'github', failOn: 'breaking', offline: true, typesFallback: false, changelog: false, transitive: false, cache: false,
      maxFiles: 100, jobs: 2, baseline: '.br-baseline.json', ignore: { symbols: ['a.*'], files: ['**/*.test.ts'] },
    }));
    expect(c).toMatchObject({ format: 'github', failOn: 'breaking', maxFiles: 100, jobs: 2, ignore: { files: ['**/*.test.ts'] } });
  });

  it.each([
    ['{', /not valid JSON/],
    ['[]', /expected a JSON object/],
    ['{"fail_on":"breaking"}', /unknown option "fail_on"/],
    ['{"format":"xml"}', /"format" must be one of/],
    ['{"failOn":"never"}', /"failOn" must be one of/],
    ['{"offline":"yes"}', /"offline" must be true or false/],
    ['{"maxFiles":0}', /"maxFiles" must be a positive integer/],
    ['{"jobs":1.5}', /"jobs" must be a positive integer/],
    ['{"baseline":""}', /"baseline" must be a file path/],
    ['{"ignore":[]}', /"ignore" must be an object/],
    ['{"ignore":{"paths":[]}}', /unknown ignore rule "paths"/],
    ['{"ignore":{"files":["ok",""]}}', /"ignore.files" must be an array/],
  ])('rejects %s', (text, message) => {
    expect(() => parseConfig(text)).toThrow(ConfigError);
    expect(() => parseConfig(text, 'cfg.json')).toThrow(message);
  });
});

describe('loadConfig', () => {
  it('searches the given directories in order and returns null when nothing is there', () => {
    const a = tmpDir('br-cfg-');
    const b = tmpDir('br-cfg-');
    expect(loadConfig({ searchDirs: [a, b], cwd: a })).toBeNull();
    writeTree(b, { 'blast-radius.config.json': '{"jobs":3}' });
    expect(loadConfig({ searchDirs: [a, b], cwd: a })?.config).toEqual({ jobs: 3 });
    writeTree(a, { 'blast-radius.config.json': '{"jobs":1}' });
    expect(loadConfig({ searchDirs: [a, b], cwd: a })?.config).toEqual({ jobs: 1 });
  });

  it('requires an explicit file to exist and names the file in errors', () => {
    const d = tmpDir('br-cfg-');
    expect(() => loadConfig({ explicit: 'nope.json', searchDirs: [], cwd: d })).toThrow(/config file not found/);
    writeFileSync(join(d, 'bad.json'), '{"zzz":1}');
    expect(() => loadConfig({ explicit: 'bad.json', searchDirs: [], cwd: d })).toThrow(/bad\.json: unknown option "zzz"/);
  });
});

describe('applyIgnore', () => {
  const r = report([
    finding('src/a.ts', 'gone'),
    finding('src\\a.test.ts', 'gone'),
    finding('src/b.ts', 'ZodError.errors', { engines: ['semantic'], semantic: { code: 2339, message: 'x' } }),
    finding('src/c.ts', 'legacyParse', { severity: 'deprecated' }),
  ]);

  it('drops findings by file glob (with Windows separators) and recomputes the counters', () => {
    const res = applyIgnore(r, { files: ['**/*.test.ts'] });
    expect(res.ignored).toBe(1);
    expect(res.report.findings.map((f) => f.file)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    expect(res.report).toMatchObject({ ignored: 1, summary: { findings: 3, confirmed: 1 } });
  });

  it('drops findings by symbol glob and combines rules', () => {
    const res = applyIgnore(r, { symbols: ['ZodError.*', 'legacy*'], files: ['src/a.ts'] });
    expect(res.report.findings.map((f) => f.file)).toEqual(['src\\a.test.ts']);
    expect(res.report).toMatchObject({ ignored: 3, summary: { findings: 1, confirmed: 0 } });
  });

  it('returns the same report when nothing matches', () => {
    expect(applyIgnore(r, { symbols: ['nothing'] })).toEqual({ report: r, ignored: 0 });
    expect(applyIgnore(r, {}).report).toBe(r);
  });

  it('makes --fail-on judge only the findings that remain', () => {
    expect(exceedsThreshold(r, 'breaking')).toBe(true);
    const all = applyIgnore(report([finding('src/a.test.ts', 'gone')]), { files: ['**/*.test.ts'] }).report;
    expect(exceedsThreshold(all, 'breaking')).toBe(false);
    expect(exceedsThreshold(all, 'deprecated')).toBe(false);
  });
});

describe('config file on the command line', () => {
  const setup = (config: object | null) => {
    const proj = tmpDir('br-proj-');
    writeTree(proj, {
      'src/a.ts': "import { parse, gone } from 'lib';\nparse('x');\ngone();\n",
      'src/a.test.ts': "import { parse } from 'lib';\nparse('y');\n",
      ...(config ? { 'blast-radius.config.json': JSON.stringify(config) } : {}),
    });
    const resolver = mapResolver({ 'lib@1': pkgDir('lib', '1.0.0', OLD_DTS), 'lib@2': pkgDir('lib', '2.0.0', NEW_DTS) });
    const out: string[] = [];
    const err: string[] = [];
    const go = (extra: string[]) => main(['lib@1', 'lib@2', '--project', proj, ...extra], { resolver, log: (m) => out.push(m), warn: (m) => err.push(m), cwd: tmpDir('br-cwd-') });
    return { proj, go, out, err };
  };

  it('tracks which flags were given', () => {
    expect([...parseArgs(['a', 'b', '--format', 'json', '--fail-on-breaking', '--offline']).given].sort()).toEqual(['--fail-on-breaking', '--format', '--offline']);
  });

  it('reads defaults from the project directory and ignores matching findings', async () => {
    const { go, out, err } = setup({ failOn: 'breaking', format: 'json', ignore: { files: ['**/*.test.ts'] } });
    expect(await go([])).toBe(1);
    const parsed = JSON.parse(out.join('\n')) as Report;
    expect(parsed.findings.every((f) => !f.file.endsWith('.test.ts'))).toBe(true);
    expect(parsed.ignored).toBeGreaterThan(0);
    expect(parsed.findings.length).toBeGreaterThan(0);
    expect(err.join('\n')).toMatch(/ignore: \d+ findings? matched ignore rules/);
  });

  it('lets command-line flags win over the file', async () => {
    const { go, out } = setup({ failOn: 'breaking', format: 'json' });
    expect(await go(['--fail-on', 'none', '--format', 'github'])).toBe(0);
    expect(out.join('\n')).toMatch(/^::error /m);
  });

  it('can be switched off or pointed elsewhere', async () => {
    const { go, out, proj } = setup({ ignore: { symbols: ['**'] } });
    await go(['--no-config', '--format', 'json']);
    expect((JSON.parse(out.join('\n')) as Report).findings.length).toBeGreaterThan(0);
    out.length = 0;
    writeFileSync(join(proj, 'other.json'), '{"ignore":{"symbols":["**"]}}');
    expect(await go(['--config', join(proj, 'other.json'), '--format', 'json', '--fail-on', 'breaking'])).toBe(0);
    expect((JSON.parse(out.join('\n')) as Report).findings).toEqual([]);
  });

  it('resolves a configured baseline next to the config file', async () => {
    const { go, out, proj } = setup({ baseline: 'accepted.json' });
    expect(await go(['--write-baseline', '--baseline', join(proj, 'accepted.json'), '--no-config'])).toBe(0);
    out.length = 0;
    expect(await go(['--format', 'json', '--fail-on', 'breaking'])).toBe(0);
    expect((JSON.parse(out.join('\n')) as Report).baseline?.suppressed).toBeGreaterThan(0);
  });

  it('exits 2 with the file name for an invalid config and rejects conflicting flags', async () => {
    const { go, err } = setup({ nonsense: true });
    expect(await go([])).toBe(2);
    expect(err.join('\n')).toMatch(/blast-radius\.config\.json: unknown option "nonsense"/);
    expect(() => parseArgs(['a', 'b', '--config', 'x.json', '--no-config'])).toThrow(/cannot be combined/);
  });
});

describe('docs/config.schema.json', () => {
  interface Validator {
    (data: unknown): boolean;
    errors?: unknown;
  }
  type AjvCtor = new (opts: object) => { compile(schema: object): Validator };
  const Ajv = ((AjvModule as unknown as { default?: AjvCtor }).default ?? AjvModule) as unknown as AjvCtor;
  const schema = JSON.parse(readFileSync(new URL('../docs/config.schema.json', import.meta.url), 'utf8')) as { properties: Record<string, unknown> };
  const validate = new Ajv({ allErrors: true }).compile(schema);

  const valid: unknown[] = [
    {},
    { $schema: 'https://example.test/s.json', format: 'sarif', failOn: 'deprecated', offline: true, typesFallback: false, changelog: false, transitive: false, cache: false, maxFiles: 50, jobs: 2, baseline: 'b.json', ignore: { files: ['**/*.test.ts'], symbols: ['Zod*'] } },
    { ignore: {} },
  ];
  const invalid: unknown[] = [
    { formatt: 'md' }, { format: 'xml' }, { failOn: 'never' }, { jobs: 0 }, { maxFiles: 1.5 }, { offline: 'yes' },
    { baseline: '' }, { ignore: { paths: [] } }, { ignore: { files: [''] } }, { ignore: { symbols: 'x' } }, [],
  ];

  it('agrees with parseConfig on what is valid', () => {
    for (const doc of valid) {
      expect(validate(doc), JSON.stringify(doc)).toBe(true);
      expect(() => parseConfig(JSON.stringify(doc))).not.toThrow();
    }
    for (const doc of invalid) {
      expect(validate(doc), JSON.stringify(doc)).toBe(false);
      expect(() => parseConfig(JSON.stringify(doc)), JSON.stringify(doc)).toThrow(ConfigError);
    }
  });

  it('describes exactly the options parseConfig knows', () => {
    const everything = { $schema: 's', format: 'md', failOn: 'none', offline: true, typesFallback: true, changelog: true, transitive: true, cache: true, maxFiles: 1, jobs: 1, baseline: 'b', ignore: {} };
    expect(Object.keys(schema.properties).sort()).toEqual(Object.keys(everything).sort());
    expect(() => parseConfig(JSON.stringify(everything))).not.toThrow();
  });

  it('requires $schema to be a string', () => {
    expect(() => parseConfig('{"$schema": 3}')).toThrow(/\$schema/);
  });
});
