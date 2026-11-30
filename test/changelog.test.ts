import { describe, expect, it } from 'vitest';
import { annotateChanges, headingVersion, noteBlocks, notesFor, parseSections, readChangelog, sectionsBetween } from '../src/changelog/index.js';
import type { ApiChange } from '../src/model/types.js';
import { tmpDir, writeTree } from './helpers.js';

const change = (name: string, extra: Partial<ApiChange> = {}): ApiChange => ({
  name, change: 'changed', breaking: true, kind: 'function', reasons: [], ...extra,
});

const LOG = `# Changelog

Everything notable.

## [3.0.0] - 2024-03-01

### Breaking changes

- \`parse\` now requires a second \`strict\` argument.
  Pass \`false\` to keep the old behaviour.
- Removed the \`legacy\` helper.

### Features

- Added \`extra\`.

## [2.1.0](https://example.test/compare/v2.0.0...v2.1.0) (2023-05-01)

- The Store.fetch method returns a Promise now.
- parse is faster.

## v2.0.0

Rewrote the internals. \`Options\` gained a \`size\` field.

\`\`\`
## 9.9.9 this is code, not a heading
\`\`\`

## 1.0.0

- Initial release with \`parse\`.
`;

describe('changelog parsing', () => {
  it('reads versions from common heading styles', () => {
    expect(headingVersion('## [3.0.0] - 2024-03-01')).toBe('3.0.0');
    expect(headingVersion('### v2.0.0')).toBe('2.0.0');
    expect(headingVersion('## [2.1.0](https://x.test/compare/v2.0.0...v2.1.0) (2023-05-01)')).toBe('2.1.0');
    expect(headingVersion('## 1.2.3-beta.1')).toBe('1.2.3-beta.1');
    expect(headingVersion('## Unreleased')).toBeUndefined();
    expect(headingVersion('Version 1.2.3')).toBeUndefined();
    expect(headingVersion('## Node 18.0 support')).toBeUndefined();
  });

  it('splits sections and ignores headings inside code fences', () => {
    const sections = parseSections(LOG);
    expect(sections.map((s) => s.version)).toEqual(['3.0.0', '2.1.0', '2.0.0', '1.0.0']);
  });

  it('selects versions above from and up to to, newest first', () => {
    const sections = parseSections(LOG);
    expect(sectionsBetween(sections, '2.0.0', '3.0.0').map((s) => s.version)).toEqual(['3.0.0', '2.1.0']);
    expect(sectionsBetween(sections, '1.0.0', '2.5.0').map((s) => s.version)).toEqual(['2.1.0', '2.0.0']);
    expect(sectionsBetween(sections, 'latest', '3.0.0')).toEqual([]);
  });

  it('keeps list items with their continuation lines and records sub-headings', () => {
    const [v3] = parseSections(LOG);
    const blocks = noteBlocks(v3?.body ?? []);
    expect(blocks[0]).toEqual({
      heading: 'Breaking changes',
      text: '- `parse` now requires a second `strict` argument.\n  Pass `false` to keep the old behaviour.',
    });
    expect(blocks.at(-1)).toEqual({ heading: 'Features', text: '- Added `extra`.' });
  });
});

describe('matching notes to changes', () => {
  const sections = sectionsBetween(parseSections(LOG), '1.0.0', '3.0.0');

  it('prefers inline-code mentions and newer releases', () => {
    const notes = notesFor(change('parse'), sections);
    expect(notes.map((n) => n.version)).toEqual(['3.0.0', '2.1.0']);
    expect(notes[0]).toEqual({
      version: '3.0.0',
      heading: 'Breaking changes',
      text: '`parse` now requires a second `strict` argument. Pass `false` to keep the old behaviour.',
    });
  });

  it('does not match inside longer identifiers or member chains', () => {
    expect(notesFor(change('pars'), sections)).toEqual([]);
    expect(notesFor(change('Options'), sections)).toHaveLength(1);
    expect(notesFor(change('fetch'), sections)).toEqual([]);
  });

  it('matches members by Owner.member and by owner plus member', () => {
    const notes = notesFor(change('Store.fetch'), sections);
    expect(notes).toEqual([{ version: '2.1.0', text: 'The Store.fetch method returns a Promise now.' }]);
  });

  it('matches the rename target as well', () => {
    const notes = notesFor(change('old', { change: 'renamed', renamedTo: 'extra' }), sections);
    expect(notes.map((n) => n.text)).toEqual(['Added `extra`.']);
  });

  it('only lets very short names match inside backticks', () => {
    const md = '## 2.0.0\n\n- Use `z` instead.\n- The z axis is gone.\n';
    const notes = notesFor(change('z'), parseSections(md));
    expect(notes.map((n) => n.text)).toEqual(['Use `z` instead.']);
  });

  it('caps the number of notes and truncates long ones', () => {
    const md = `## 2.0.0\n\n${Array.from({ length: 6 }, (_, i) => `- \`thing\` changed ${i}`).join('\n')}\n\n- \`thing\` ${'x '.repeat(400)}\n`;
    const notes = notesFor(change('thing'), parseSections(md));
    expect(notes).toHaveLength(3);
    const long = notesFor(change('thing'), parseSections(`## 2.0.0\n\n- \`thing\` ${'x '.repeat(400)}\n`));
    expect(long[0]?.text.length).toBeLessThanOrEqual(400);
    expect(long[0]?.text.endsWith('…')).toBe(true);
  });
});

describe('annotateChanges', () => {
  const changes = [change('parse'), change('unmentioned'), change('legacy', { change: 'removed' })];

  it('adds notes only to changes that are mentioned', () => {
    const { changes: out, versions } = annotateChanges(changes, LOG, '2.0.0', '3.0.0');
    expect(versions).toEqual(['3.0.0', '2.1.0']);
    expect(out[0]?.notes?.[0]?.version).toBe('3.0.0');
    expect(out[1]).toBe(changes[1]);
    expect(out[2]?.notes?.[0]?.text).toBe('Removed the `legacy` helper.');
  });

  it('returns the changes unchanged without a changelog or a covered range', () => {
    expect(annotateChanges(changes, undefined, '1.0.0', '2.0.0')).toEqual({ changes, versions: [] });
    expect(annotateChanges(changes, LOG, '3.0.0', '4.0.0')).toEqual({ changes, versions: [] });
    expect(annotateChanges(changes, 'no versions here', '1.0.0', '2.0.0').versions).toEqual([]);
  });
});

describe('readChangelog', () => {
  it('finds the file regardless of case and returns undefined when absent', () => {
    const d = tmpDir('br-changelog-');
    expect(readChangelog(d)).toBeUndefined();
    writeTree(d, { 'Changelog.md': '## 1.0.0\n' });
    expect(readChangelog(d)).toBe('## 1.0.0\n');
    expect(readChangelog(`${d}/missing`)).toBeUndefined();
  });
});
