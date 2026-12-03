import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/index.js';
import type { ApiChange, CallSite, Report } from '../src/model/types.js';
import { buildReport, renderGithub } from '../src/report/index.js';
import { escapeData, escapeProperty } from '../src/report/github.js';
import { NEW_DTS, OLD_DTS, mapResolver, pkgDir, project } from './cli-fixtures.js';

const change = (over: Partial<ApiChange>): ApiChange => ({ name: 'parse', change: 'changed', breaking: true, kind: 'function', reasons: ['required parameter "strict" added'], ...over });
const site = (over: Partial<CallSite> = {}): CallSite => ({ file: 'src/a.ts', line: 3, column: 5, symbol: 'parse', kind: 'use', text: '', usage: 'call', ...over });

function sample(): Report {
  return buildReport(
    [change({}), change({ name: 'old', breaking: false, deprecated: 'use parse\nnow: 100%', reasons: [] })],
    [site(), site({ symbol: 'old', path: 'old', file: 'src\\dir, one\\b.ts', line: 9, column: 1 })],
    { pkg: 'lib', oldLabel: '1.0.0', newLabel: '2.0.0', scanned: true },
  );
}

describe('workflow command escaping', () => {
  it('escapes data and properties as the runner expects', () => {
    expect(escapeData('50%\r\nnext')).toBe('50%25%0D%0Anext');
    expect(escapeData('a:b,c')).toBe('a:b,c');
    expect(escapeProperty('a:b,c%')).toBe('a%3Ab%2Cc%25');
  });
});

describe('--format github', () => {
  it('emits one command per finding with file, line and column, and a closing notice', () => {
    const lines = renderGithub(sample()).trimEnd().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^::error file=src\/a\.ts,line=3,col=5,title=blast-radius%3A breaking change::/);
    expect(lines[1]).toMatch(/^::warning file=src\/dir%2C one\/b\.ts,line=9,col=1,title=blast-radius%3A deprecated API::/);
    expect(lines[2]).toBe('::notice title=blast-radius::lib 1.0.0 → 2.0.0: 1 breaking, 1 deprecated in 2 call sites');
  });

  it('keeps every command on a single line even when messages contain newlines', () => {
    for (const line of renderGithub(sample()).trimEnd().split('\n')) expect(line).toMatch(/^::(error|warning|notice)( |::)/);
  });

  it('prefixes the project directory with forward slashes', () => {
    const out = renderGithub(sample(), { pathPrefix: 'packages\\app/' });
    expect(out).toContain('file=packages/app/src/a.ts,');
    expect(out).not.toContain('\\');
  });

  it('labels type errors proven by the semantic engine with the TypeScript code', () => {
    const report = buildReport([change({})], [site()], {
      pkg: 'lib', scanned: true,
      upgrade: { findings: [{ file: 'src/a.ts', line: 3, column: 5, endLine: 3, code: 2554, message: 'Expected 2 arguments, but got 1.', symbol: 'parse', path: 'parse', site: site() }], filesChecked: 1, unrelated: 0 },
    });
    expect(renderGithub(report)).toContain('title=blast-radius%3A TS2554 after upgrade::');
  });

  it('reports only the notice for a clean analysis', () => {
    const clean = buildReport([], [], { pkg: 'lib', oldLabel: '1.0.0', newLabel: '1.1.0', scanned: true });
    expect(renderGithub(clean)).toBe('::notice title=blast-radius::lib 1.0.0 → 1.1.0: 0 breaking, 0 deprecated in 0 call sites\n');
  });

  it('is selectable on the command line and uses --sarif-prefix for paths', async () => {
    const out: string[] = [];
    const resolver = mapResolver({ 'lib@1': pkgDir('lib', '1.0.0', OLD_DTS), 'lib@2': pkgDir('lib', '2.0.0', NEW_DTS) });
    const code = await main(['lib@1', 'lib@2', '--project', project(), '--format', 'github', '--sarif-prefix', 'app', '--fail-on', 'breaking'], {
      resolver, log: (m) => out.push(m), warn: () => undefined,
    });
    expect(code).toBe(1);
    const text = out.join('\n');
    expect(text).toMatch(/^::error file=app\/src\/a\.ts,line=2,col=1,/m);
    expect(text).toMatch(/^::notice title=blast-radius::lib 1\.0\.0 → 2\.0\.0: /m);
  });
});
