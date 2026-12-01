import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UsageError, main, parseArgs } from '../src/cli/index.js';
import { applyPlan, planFixes, renderPlan, selectRenames } from '../src/fix/index.js';
import type { Report } from '../src/model/types.js';
import { mapResolver, pkgDir } from './cli-fixtures.js';
import { tmpDir, writeTree } from './helpers.js';

const OLD = 'export declare function fetchUser(id: string): Promise<User>;\nexport interface User { id: string }\nexport declare function keep(): void;\n';
const NEW = 'export declare function fetchUsers(id: string): Promise<User>;\nexport interface User { id: string }\nexport declare function keep(): void;\n';
const APP = "import { fetchUser, keep } from 'lib';\nkeep();\nexport const u = fetchUser('1');\n";

function setup(): { root: string; argv: string[]; resolver: ReturnType<typeof mapResolver> } {
  const root = tmpDir('br-fix-');
  writeTree(root, { 'src/app.ts': APP, 'src/other.ts': 'export const x = 1;\n', 'tsconfig.json': '{"compilerOptions":{"strict":true,"module":"nodenext","moduleResolution":"nodenext"},"include":["src"]}' });
  const resolver = mapResolver({ old: pkgDir('lib', '1.0.0', OLD), new: pkgDir('lib', '2.0.0', NEW) });
  return { root, argv: ['old', 'new', '--project', root, '--format', 'json', '--no-color'], resolver };
}

async function exec(argv: string[], resolver: ReturnType<typeof mapResolver>) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { resolver, log: (m) => out.push(m), warn: (m) => err.push(m) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('parseArgs for --fix', () => {
  it('reads the flags', () => {
    const o = parseArgs(['a', 'b', '--project', 'p', '--fix', '--write', '--fix-min-confidence', '0.5']);
    expect([o.fix, o.write, o.fixMinConfidence]).toEqual([true, true, 0.5]);
    expect(parseArgs(['a', 'b']).fixMinConfidence).toBe(0.7);
  });

  it.each([
    [['a', 'b', '--fix'], /needs --project/],
    [['a', 'b', '--project', 'p', '--write'], /only works together with --fix/],
    [['a', 'b', '--project', 'p', '--fix', '--fix-min-confidence', '2'], /between 0 and 1/],
    [['a', 'b', '--project', 'p', '--fix', '--fix-min-confidence', 'x'], /between 0 and 1/],
    [['a', '/b', '--project', 'p', '--fix', '--watch'], /cannot be combined with --watch/],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(UsageError);
    expect(() => parseArgs(argv)).toThrow(message);
  });
});

describe('blast-radius --fix', () => {
  it('previews the diff and leaves files untouched by default', async () => {
    const { root, argv, resolver } = setup();
    const r = await exec([...argv, '--format', 'md', '--fix'], resolver);
    expect(r.out).toContain("-import { fetchUser, keep } from 'lib';");
    expect(r.out).toContain("+import { fetchUsers, keep } from 'lib';");
    expect(r.out).toContain("+export const u = fetchUsers('1');");
    expect(r.out).toContain('--fix: 2 edits in 1 file; re-run with --write to apply');
    expect(readFileSync(join(root, 'src/app.ts'), 'utf8')).toBe(APP);
  });

  it('applies the rewrite with --write and a second run finds nothing to do', async () => {
    const { root, argv, resolver } = setup();
    const r = await exec([...argv, '--format', 'md', '--fix', '--write'], resolver);
    expect(r.out).toContain('--fix: rewrote 1 file: src/app.ts');
    expect(readFileSync(join(root, 'src/app.ts'), 'utf8')).toBe("import { fetchUsers, keep } from 'lib';\nkeep();\nexport const u = fetchUsers('1');\n");
    expect(readFileSync(join(root, 'src/other.ts'), 'utf8')).toBe('export const x = 1;\n');
  });

  it('keeps a JSON report on stdout parseable and sends the diff to the diagnostics stream', async () => {
    const { argv, resolver } = setup();
    const r = await exec([...argv, '--fix'], resolver);
    expect(() => { JSON.parse(r.out); }).not.toThrow();
    expect(r.err).toContain('+import { fetchUsers, keep }');
  });

  it('reports when nothing needs rewriting', async () => {
    const { root, argv, resolver } = setup();
    writeTree(root, { 'src/app.ts': "import { keep } from 'lib';\nkeep();\n" });
    const r = await exec([...argv, '--format', 'md', '--fix'], resolver);
    expect(r.out).toContain('--fix: nothing to rewrite');
  });

  it('skips renames below the confidence threshold and says so', async () => {
    const { argv, resolver } = setup();
    const r = await exec([...argv, '--format', 'md', '--fix', '--fix-min-confidence', '1'], resolver);
    expect(r.out).toContain('--fix: nothing to rewrite');
    expect(r.err).toMatch(/fetchUser → fetchUsers: confidence \d\.\d\d is below 1/);
  });
});

describe('planFixes', () => {
  const report = (over: Partial<Report> = {}): Report => ({
    schemaVersion: 1, package: 'lib', from: '1', to: '2', scanned: true,
    summary: { total: 0, breaking: 0, added: 0, removed: 0, renamed: 0, changed: 0, impactedSymbols: 0, callSites: 0, findings: 0, confirmed: 0 },
    changes: [], impacted: [], untouched: [], findings: [], semantic: null, ...over,
  });
  const change = { name: 'old', change: 'renamed' as const, breaking: true, kind: 'function' as const, reasons: [], renamedTo: 'next', confidence: 0.9 };
  const finding = (file: string) => ({ id: file, severity: 'breaking' as const, symbol: 'old', path: 'old', file, line: 1, column: 1, engines: ['structural' as const] });

  it('selects top-level renames, drops members and low confidence, strips subpath prefixes', () => {
    const { renames, skipped } = selectRenames(report({
      changes: [change, { ...change, name: './sub#sunk', renamedTo: 'sank' }, { ...change, name: 'C.m', renamedTo: 'C.n' }, { ...change, name: 'weak', renamedTo: 'w', confidence: 0.5 }],
    }));
    expect(renames).toEqual([{ from: 'old', to: 'next' }, { from: 'sunk', to: 'sank' }]);
    expect(skipped).toHaveLength(2);
  });

  it('plans, renders and applies, and refuses to overwrite a file edited in between', () => {
    const root = tmpDir('br-plan-');
    writeTree(root, { 'a.ts': "import { old } from 'lib';\nold();\n", 'b.ts': "import { old } from 'lib';\nold();\n" });
    const plan = planFixes(report({ changes: [change], findings: [finding('a.ts'), finding('b.ts'), finding('missing.ts')] }), root);
    expect(plan.files.map((f) => f.file)).toEqual(['a.ts', 'b.ts']);
    expect(plan.skipped.join()).toContain('missing.ts: cannot read');
    expect(renderPlan(plan)).toContain('--- a/b.ts');
    writeTree(root, { 'b.ts': "import { old } from 'lib';\nold(1);\n" });
    expect(applyPlan(plan, root)).toEqual({ written: ['a.ts'], conflicts: ['b.ts'] });
    expect(readFileSync(join(root, 'b.ts'), 'utf8')).toContain('old(1)');
  });

  it('plans nothing without a package name', () => {
    const plan = planFixes(report({ package: null, changes: [change], findings: [finding('a.ts')] }), '/nonexistent');
    expect(plan.files).toEqual([]);
    expect(plan.skipped[0]).toContain('package name is unknown');
  });
});
