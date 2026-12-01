import { describe, expect, it } from 'vitest';
import { applyEdits, renameInSource, unifiedDiff } from '../src/fix/index.js';

const R = [{ from: 'parseUrl', to: 'parseURL' }, { from: 'Opts', to: 'Options' }];
const run = (src: string, renames = R, file = 'a.ts') => renameInSource(file, src, 'lib', renames);

describe('renameInSource', () => {
  it('renames the import and every use of the local binding, including types and shorthand', () => {
    const src = [
      "import { parseUrl, type Opts } from 'lib';",
      'const o: Opts = {};',
      'const x = parseUrl("a", o);',
      'export const api = { parseUrl };',
      'export { parseUrl };',
      '',
    ].join('\n');
    const out = run(src);
    expect(out.text).toBe([
      "import { parseURL, type Options } from 'lib';",
      'const o: Options = {};',
      'const x = parseURL("a", o);',
      'export const api = { parseUrl: parseURL };',
      'export { parseURL as parseUrl };',
      '',
    ].join('\n'));
    expect(out.applied.map((r) => r.from).sort()).toEqual(['Opts', 'parseUrl']);
  });

  it('only renames the imported name when the import is already aliased', () => {
    const out = run("import { parseUrl as p } from 'lib/sub';\np('x');\n");
    expect(out.text).toBe("import { parseURL as p } from 'lib/sub';\np('x');\n");
  });

  it('leaves shadowed locals and same-named properties alone', () => {
    const src = "import { parseUrl } from 'lib';\nfunction f(parseUrl: number) { return parseUrl; }\nconst o = { parseUrl: 1 };\no.parseUrl;\nparseUrl('x');\n";
    const out = run(src);
    expect(out.text).toBe("import { parseURL } from 'lib';\nfunction f(parseUrl: number) { return parseUrl; }\nconst o = { parseUrl: 1 };\no.parseUrl;\nparseURL('x');\n");
  });

  it('keeps the local name with "as" when the new name is already taken in the file', () => {
    const src = "import { parseUrl } from 'lib';\nconst parseURL = 1;\nparseUrl('x');\n";
    const out = run(src);
    expect(out.text).toBe("import { parseURL as parseUrl } from 'lib';\nconst parseURL = 1;\nparseUrl('x');\n");
    expect(out.notes[0]).toContain('already used');
  });

  it('rewrites namespace member access and qualified type names', () => {
    const src = "import * as lib from 'lib';\nlib.parseUrl('x');\nlet t: lib.Opts;\nconst other = { parseUrl: 1 }; other.parseUrl;\n";
    const out = run(src);
    expect(out.text).toBe("import * as lib from 'lib';\nlib.parseURL('x');\nlet t: lib.Options;\nconst other = { parseUrl: 1 }; other.parseUrl;\n");
  });

  it('re-exports under the old name so downstream importers keep working', () => {
    const out = run("export { parseUrl } from 'lib';\nexport { Opts as O } from 'lib';\n");
    expect(out.text).toBe("export { parseURL as parseUrl } from 'lib';\nexport { Options as O } from 'lib';\n");
  });

  it('ignores other packages and packages whose name merely starts the same', () => {
    const src = "import { parseUrl } from 'library';\nimport { Opts } from 'other/lib';\nparseUrl(Opts);\n";
    expect(run(src)).toMatchObject({ text: src, edits: 0, applied: [] });
  });

  it('handles TSX and JavaScript files', () => {
    const tsx = run("import { parseUrl } from 'lib';\nconst el = <a href={parseUrl('x')} />;\n", R, 'a.tsx');
    expect(tsx.text).toContain("href={parseURL('x')}");
    const js = run("import { parseUrl } from 'lib/sub';\nparseUrl('x');\n", R, 'a.mjs');
    expect(js.text).toBe("import { parseURL } from 'lib/sub';\nparseURL('x');\n");
  });

  it('is idempotent', () => {
    const once = run("import { parseUrl } from 'lib';\nparseUrl('x');\n").text;
    expect(run(once)).toMatchObject({ text: once, edits: 0 });
  });
});

describe('applyEdits', () => {
  it('applies edits in any order and rejects overlaps', () => {
    expect(applyEdits('abcdef', [{ start: 4, end: 6, text: 'X' }, { start: 0, end: 1, text: 'YY' }])).toBe('YYbcdX');
    expect(() => applyEdits('abcdef', [{ start: 0, end: 3, text: '' }, { start: 2, end: 4, text: '' }])).toThrow('overlapping');
  });
});

describe('unifiedDiff', () => {
  const body = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
  it('is empty for equal texts', () => {
    expect(unifiedDiff('a.ts', 'x\n', 'x\n')).toBe('');
  });

  it('shows changed lines with three lines of context', () => {
    const after = body.map((l, i) => (i === 5 ? 'changed' : l));
    expect(unifiedDiff('src/a.ts', `${body.join('\n')}\n`, `${after.join('\n')}\n`)).toBe(
      ['--- a/src/a.ts', '+++ b/src/a.ts', '@@ -3,7 +3,7 @@', ' line 3', ' line 4', ' line 5', '-line 6', '+changed', ' line 7', ' line 8', ' line 9', ''].join('\n'),
    );
  });

  it('merges nearby changes into one hunk and splits distant ones', () => {
    const near = body.map((l, i) => (i === 1 || i === 4 ? `${l}!` : l));
    expect(unifiedDiff('f', body.join('\n'), near.join('\n')).match(/^@@/gm)).toHaveLength(1);
    const far = body.map((l, i) => (i === 0 || i === 11 ? `${l}!` : l));
    expect(unifiedDiff('f', body.join('\n'), far.join('\n')).match(/^@@/gm)).toHaveLength(2);
  });

  it('handles added and removed lines', () => {
    const d = unifiedDiff('f', 'a\nb\nc\n', 'a\nb\nnew\nc\n');
    expect(d).toContain('+new');
    expect(d).toContain('@@ -1,3 +1,4 @@');
  });
});
