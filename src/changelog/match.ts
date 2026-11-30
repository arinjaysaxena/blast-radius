// Attach the changelog paragraphs that mention a changed symbol to the change.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ApiChange, ChangelogNote } from '../model/types.js';
import { CHANGELOG_FILES, noteBlocks, parseSections, sectionsBetween } from './parse.js';
import type { ChangelogSection, NoteBlock } from './parse.js';

export const MAX_NOTES = 3;
export const MAX_NOTE_LENGTH = 400;
/** Names shorter than this only match inside backticks, so `z` or `fn` does not hit every sentence. */
const MIN_BARE_NAME = 4;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Read the package's changelog from `dir`, matching file names case-insensitively. Undefined when there is none. */
export function readChangelog(dir: string): string | undefined {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  for (const wanted of CHANGELOG_FILES) {
    const hit = names.find((n) => n.toLowerCase() === wanted.toLowerCase());
    if (hit && existsSync(join(dir, hit))) {
      try {
        return readFileSync(join(dir, hit), 'utf8');
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** Identifier regex that is not part of a longer identifier or property chain. */
const ident = (name: string): RegExp => new RegExp(`(?<![\\w$.#])${escapeRe(name)}(?![\\w$])`);

interface Matcher {
  /** True when `text` mentions the symbol. */
  test(text: string): boolean;
  /** True when the mention sits in inline code, which makes it a stronger hit. */
  code(text: string): boolean;
}

/** What to look for: the symbol itself (members as `Owner.member`, `Owner#member` or member plus owner) and its rename target. */
function matcherFor(change: ApiChange): Matcher | undefined {
  const names = [change.name, ...(change.renamedTo ? [change.renamedTo] : [])];
  const tests: ((t: string) => boolean)[] = [];
  const codeTests: ((t: string) => boolean)[] = [];
  for (const name of names) {
    const dot = name.lastIndexOf('.');
    const owner = dot > 0 ? name.slice(0, dot) : undefined;
    const leaf = dot > 0 ? name.slice(dot + 1) : name;
    const full = owner ? new RegExp(`(?<![\\w$.#])${escapeRe(owner)}[.#]${escapeRe(leaf)}(?![\\w$])`) : ident(name);
    const inCode = (t: string, re: RegExp): boolean => (t.match(/`[^`\n]+`/g) ?? []).some((c) => re.test(c));
    tests.push((t) => full.test(t) && (owner !== undefined || name.length >= MIN_BARE_NAME || inCode(t, full)));
    codeTests.push((t) => inCode(t, full));
    if (owner) {
      // `Store` and `fetch` both appear in one note: `Store.fetch` was documented as "fetch on Store".
      const o = ident(owner);
      const l = ident(leaf);
      tests.push((t) => leaf.length >= MIN_BARE_NAME && o.test(t) && l.test(t));
    }
  }
  if (!tests.length) return undefined;
  return { test: (t) => tests.some((f) => f(t)), code: (t) => codeTests.some((f) => f(t)) };
}

const truncate = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= MAX_NOTE_LENGTH ? flat : `${flat.slice(0, MAX_NOTE_LENGTH - 1).trimEnd()}…`;
};

/** Strip the list bullet so notes read as sentences. */
const unbullet = (text: string): string => text.replace(/^\s*(?:[*+-]|\d+[.)])\s+/, '');

interface Candidate {
  note: ChangelogNote;
  rank: number;
}

/** Notes for one change, best first: inline-code mentions before prose mentions, newer versions before older. */
export function notesFor(change: ApiChange, sections: readonly ChangelogSection[], blocksOf: (s: ChangelogSection) => NoteBlock[] = (s) => noteBlocks(s.body)): ChangelogNote[] {
  const matcher = matcherFor(change);
  if (!matcher) return [];
  const found: Candidate[] = [];
  const seen = new Set<string>();
  sections.forEach((section, order) => {
    for (const block of blocksOf(section)) {
      if (!matcher.test(block.text)) continue;
      const text = truncate(unbullet(block.text));
      const key = `${section.version}\0${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({
        note: { version: section.version, text, ...(block.heading ? { heading: block.heading } : {}) },
        rank: (matcher.code(block.text) ? 0 : 1000) + order,
      });
    }
  });
  return found.sort((a, b) => a.rank - b.rank).slice(0, MAX_NOTES).map((c) => c.note);
}

export interface AnnotateResult {
  changes: ApiChange[];
  /** Versions whose sections were searched; empty when no changelog covers the range. */
  versions: string[];
}

/**
 * Return `changes` with a `notes` array on each change that a release note in (`from`, `to`] mentions. Changes
 * without a mention are returned untouched, so reports for packages without changelogs are unchanged.
 */
export function annotateChanges(changes: readonly ApiChange[], markdown: string | undefined, from: string, to: string): AnnotateResult {
  if (!markdown) return { changes: [...changes], versions: [] };
  const sections = sectionsBetween(parseSections(markdown), from, to);
  if (!sections.length) return { changes: [...changes], versions: [] };
  const cache = new Map<ChangelogSection, NoteBlock[]>();
  const blocksOf = (s: ChangelogSection): NoteBlock[] => {
    let hit = cache.get(s);
    if (!hit) cache.set(s, (hit = noteBlocks(s.body)));
    return hit;
  };
  const out = changes.map((c) => {
    const notes = notesFor(c, sections, blocksOf);
    return notes.length ? { ...c, notes } : c;
  });
  return { changes: out, versions: sections.map((s) => s.version) };
}
