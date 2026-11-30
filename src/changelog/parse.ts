// Split a Markdown changelog into per-version sections and sections into note blocks.
import semver from 'semver';

export interface ChangelogSection {
  /** Normalised semver of the heading, e.g. `2.0.0` for `## [v2.0.0] - 2024-01-02`. */
  version: string;
  /** Lines below the heading, up to the next version heading. */
  body: string[];
}

export const CHANGELOG_FILES = ['CHANGELOG.md', 'CHANGES.md', 'HISTORY.md', 'RELEASES.md', 'NEWS.md', 'CHANGELOG', 'CHANGES', 'HISTORY'];

const VERSION = /(?<![\w.])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?![\w.]*\d)/;
const ATX = /^ {0,3}#{1,4}\s+(.*)$/;
const FENCE = /^ {0,3}(```|~~~)/;

/** The semver a heading line announces, or undefined when it is not a version heading. */
export function headingVersion(line: string): string | undefined {
  const m = ATX.exec(line);
  if (!m) return undefined;
  // Strip link syntax so `[1.2.3](https://…/compare/v1.2.2...v1.2.3)` yields the first version only.
  const text = (m[1] ?? '').replace(/\]\([^)]*\)/g, ']');
  const v = VERSION.exec(text)?.[1];
  return v && semver.valid(v) ? v : undefined;
}

/** Version sections in file order. Text before the first version heading is ignored; fenced code is never a heading. */
export function parseSections(markdown: string): ChangelogSection[] {
  const sections: ChangelogSection[] = [];
  let current: ChangelogSection | undefined;
  let fence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (FENCE.test(line)) fence = !fence;
    const version = fence ? undefined : headingVersion(line);
    if (version) {
      current = { version, body: [] };
      sections.push(current);
    } else current?.body.push(line);
  }
  return sections;
}

/** Sections whose version is above `from` and at most `to`, newest first. */
export function sectionsBetween(sections: readonly ChangelogSection[], from: string, to: string): ChangelogSection[] {
  if (!semver.valid(from) || !semver.valid(to)) return [];
  return sections
    .filter((s) => semver.gt(s.version, from) && semver.lte(s.version, to))
    .sort((a, b) => semver.rcompare(a.version, b.version));
}

/**
 * Paragraphs and list items of a section body. A list item keeps its indented continuation lines; the nearest
 * sub-heading (`### Breaking changes`) is attached so a note can say where it was found.
 */
export interface NoteBlock {
  text: string;
  heading?: string;
}

export function noteBlocks(body: readonly string[]): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  let heading: string | undefined;
  let buf: string[] = [];
  let fence = false;
  const flush = (): void => {
    const text = buf.join('\n').trim();
    if (text) blocks.push(heading ? { text, heading } : { text });
    buf = [];
  };
  for (const line of body) {
    if (FENCE.test(line)) {
      fence = !fence;
      buf.push(line);
      continue;
    }
    if (fence) {
      buf.push(line);
      continue;
    }
    const h = /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      heading = h[1] ?? undefined;
    } else if (!line.trim()) flush();
    else if (/^[*+-]\s|^\d+[.)]\s/.test(line)) {
      flush();
      buf.push(line);
    } else buf.push(line);
  }
  flush();
  return blocks;
}
