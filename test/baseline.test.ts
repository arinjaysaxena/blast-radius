import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BaselineError, applyBaseline, emptyBaseline, loadBaseline, parseBaseline, recordBaseline, serializeBaseline } from '../src/baseline/index.js';
import { UsageError, main, parseArgs } from '../src/cli/index.js';
import type { Finding, Report } from '../src/model/types.js';
import { exceedsThreshold } from '../src/report/index.js';
import { mapResolver, pkgDir } from './cli-fixtures.js';
import { tmpDir, writeTree } from './helpers.js';

const finding = (file: string, line: number, path: string, extra: Partial<Finding> = {}): Finding => ({
  id: `${file}:${line}:1:${path}`, severity: 'breaking', symbol: path.split('.')[0] ?? path, path, file, line, column: 1, engines: ['structural'], ...extra,
});

function report(findings: Finding[], over: Partial<Report> = {}): Report {
  return {
    schemaVersion: 1, package: 'lib', from: '1.0.0', to: '2.0.0', scanned: true,
    summary: { total: 1, breaking: 1, added: 0, removed: 1, renamed: 0, changed: 0, impactedSymbols: 1, callSites: findings.length, findings: findings.length, confirmed: findings.filter((f) => f.engines.includes('semantic')).length },
    changes: [], impacted: [], untouched: [], findings, semantic: null, ...over,
  };
}

describe('recordBaseline / applyBaseline', () => {
  const r = report([
    finding('src/a.ts', 3, 'gone'),
    finding('src/a.ts', 9, 'gone'),
    finding('src\\b.ts', 1, 'parse', { severity: 'deprecated' }),
    finding('src/c.ts', 2, 'Err.errors', { engines: ['semantic'], semantic: { code: 2339, message: 'nope' } }),
  ]);

  it('groups findings by file, path, severity and code, ignoring line numbers', () => {
    const b = recordBaseline(r);
    expect(b.entries).toEqual([
      { package: 'lib', severity: 'breaking', path: 'gone', file: 'src/a.ts', count: 2 },
      { package: 'lib', severity: 'deprecated', path: 'parse', file: 'src/b.ts', count: 1 },
      { package: 'lib', severity: 'breaking', path: 'Err.errors', file: 'src/c.ts', code: 2339, count: 1 },
    ].sort((x, y) => x.file.localeCompare(y.file)));
  });

  it('suppresses everything it recorded, even after lines move', () => {
    const moved = report(r.findings.map((f) => ({ ...f, line: f.line + 10 })));
    const res = applyBaseline(moved, recordBaseline(r));
    expect(res.suppressed).toBe(4);
    expect(res.report.findings).toEqual([]);
    expect(res.report.summary).toMatchObject({ findings: 0, confirmed: 0, callSites: 4 });
    expect(res.report.baseline).toEqual({ suppressed: 4 });
  });

  it('keeps findings beyond the accepted count and findings in new places', () => {
    const grown = report([...r.findings, finding('src/a.ts', 20, 'gone'), finding('src/new.ts', 1, 'gone')]);
    const res = applyBaseline(grown, recordBaseline(r));
    expect(res.report.findings.map((f) => `${f.file}:${f.line}`)).toEqual(['src/a.ts:20', 'src/new.ts:1']);
    expect(res.suppressed).toBe(4);
  });

  it('only applies entries of the same package and does not touch the input', () => {
    const b = recordBaseline(report([finding('src/a.ts', 1, 'gone')], { package: 'other' }));
    const res = applyBaseline(r, b);
    expect(res.suppressed).toBe(0);
    expect(res.report.findings).toHaveLength(4);
    expect(r.findings).toHaveLength(4);
    expect(r.baseline).toBeUndefined();
  });

  it('keeps other packages when re-recording', () => {
    const other = recordBaseline(report([finding('x.ts', 1, 'a')], { package: 'zed' }));
    const merged = recordBaseline(r, other);
    expect(merged.entries.map((e) => e.package)).toEqual(['lib', 'lib', 'lib', 'zed']);
    const again = recordBaseline(report([]), merged);
    expect(again.entries.map((e) => e.package)).toEqual(['zed']);
  });

  it('refuses to record a report without a package name', () => {
    expect(() => recordBaseline(report([], { package: null }))).toThrow(BaselineError);
  });
});

describe('exceedsThreshold with a baseline', () => {
  it('ignores API-level counters and judges only the remaining findings', () => {
    const accepted = applyBaseline(report([finding('a.ts', 1, 'gone')]), recordBaseline(report([finding('a.ts', 1, 'gone')]))).report;
    expect(exceedsThreshold(accepted, 'breaking')).toBe(false);
    expect(exceedsThreshold(accepted, 'deprecated')).toBe(false);
    const fresh = applyBaseline(report([finding('b.ts', 1, 'gone')]), emptyBaseline()).report;
    expect(exceedsThreshold(fresh, 'breaking')).toBe(true);
    const warnOnly = applyBaseline(report([finding('b.ts', 1, 'p', { severity: 'deprecated' })]), emptyBaseline()).report;
    expect(exceedsThreshold(warnOnly, 'breaking')).toBe(false);
    expect(exceedsThreshold(warnOnly, 'deprecated')).toBe(true);
  });

  it('is unchanged without a baseline', () => {
    expect(exceedsThreshold(report([]), 'breaking')).toBe(true);
  });
});

describe('parseBaseline', () => {
  it('round-trips the serialised form', () => {
    const b = recordBaseline(report([finding('src/a.ts', 3, 'gone')]));
    expect(parseBaseline(serializeBaseline(b))).toEqual(b);
  });

  it.each([
    ['not json', /not valid JSON/],
    ['[]', /expected a JSON object/],
    ['{"version":2,"entries":[]}', /unsupported version 2/],
    ['{"version":1}', /"entries" must be an array/],
    ['{"version":1,"entries":[null]}', /entries\[0\] must be an object/],
    ['{"version":1,"entries":[{"package":"p","path":"x","file":"f","severity":"bad","count":1}]}', /severity/],
    ['{"version":1,"entries":[{"package":"p","path":"x","file":"f","severity":"breaking","count":0}]}', /count/],
    ['{"version":1,"entries":[{"package":"p","path":"x","severity":"breaking","count":1}]}', /string package, path and file/],
  ])('rejects %s', (text, message) => {
    expect(() => parseBaseline(text, 'b.json')).toThrow(BaselineError);
    expect(() => parseBaseline(text, 'b.json')).toThrow(message);
  });

  it('reports a missing file unless it may be missing', () => {
    const p = join(tmpDir('br-bl-'), 'nope.json');
    expect(() => loadBaseline(p)).toThrow(/not found/);
    expect(loadBaseline(p, { allowMissing: true })).toEqual(emptyBaseline());
  });
});

describe('parseArgs for --baseline', () => {
  it('reads the flags', () => {
    const o = parseArgs(['a', 'b', '--project', 'p', '--baseline', 'x.json', '--write-baseline']);
    expect([o.baseline, o.writeBaseline]).toEqual(['x.json', true]);
    expect(parseArgs(['a', 'b']).baseline).toBeNull();
  });

  it.each([
    [['a', 'b', '--project', 'p', '--write-baseline'], /needs --baseline/],
    [['a', 'b', '--baseline', 'x.json'], /needs --project/],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(UsageError);
    expect(() => parseArgs(argv)).toThrow(message);
  });
});

describe('blast-radius --baseline', () => {
  const OLD = 'export declare function a(): void;\nexport declare function b(): void;\n';
  const NEW = 'export declare function b(): void;\n';
  function setup() {
    const root = tmpDir('br-bl-proj-');
    writeTree(root, {
      'src/app.ts': "import { a, b } from 'lib';\na();\nb();\n",
      'tsconfig.json': '{"compilerOptions":{"strict":true,"module":"nodenext","moduleResolution":"nodenext"},"include":["src"]}',
    });
    const resolver = mapResolver({ old: pkgDir('lib', '1.0.0', OLD), new: pkgDir('lib', '2.0.0', NEW) });
    return { root, resolver, file: join(root, 'accepted.json'), argv: ['old', 'new', '--project', root, '--format', 'json', '--fail-on', 'breaking', '--no-color'] };
  }
  async function exec(argv: string[], resolver: ReturnType<typeof mapResolver>) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(argv, { resolver, log: (m) => out.push(m), warn: (m) => err.push(m) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  }

  it('fails, records the findings, then passes with only the known findings left', async () => {
    const { resolver, file, argv } = setup();
    const first = await exec(argv, resolver);
    expect(first.code).toBe(1);

    const rec = await exec([...argv, '--baseline', file, '--write-baseline'], resolver);
    expect(rec.code).toBe(0);
    expect(rec.err).toContain('recorded');
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { version: number; entries: { path: string; count: number }[] };
    expect(saved.version).toBe(1);
    expect(saved.entries.map((e) => e.path)).toContain('a');

    const again = await exec([...argv, '--baseline', file], resolver);
    expect(again.code).toBe(0);
    const doc = JSON.parse(again.out) as Report;
    expect(doc.findings).toEqual([]);
    expect(doc.baseline?.suppressed).toBeGreaterThan(0);
    expect(again.err).toContain('known finding');
  });

  it('reports a finding that is not in the baseline', async () => {
    const { root, resolver, file, argv } = setup();
    await exec([...argv, '--baseline', file, '--write-baseline'], resolver);
    writeTree(root, { 'src/more.ts': "import { a } from 'lib';\nexport const x = a();\n" });
    const r = await exec([...argv, '--baseline', file], resolver);
    expect(r.code).toBe(1);
    const doc = JSON.parse(r.out) as Report;
    expect(new Set(doc.findings.map((f) => f.file))).toEqual(new Set(['src/more.ts']));
  });

  it('fails with exit code 2 for a missing or broken baseline file', async () => {
    const { root, resolver, file, argv } = setup();
    const missing = await exec([...argv, '--baseline', file], resolver);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain('baseline file not found');
    writeTree(root, { 'accepted.json': '{oops' });
    const broken = await exec([...argv, '--baseline', file], resolver);
    expect(broken.code).toBe(2);
    expect(broken.err).toContain('not valid JSON');
    expect(existsSync(file)).toBe(true);
  });
});
