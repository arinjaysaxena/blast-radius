// Unified diff rendering for codemod previews.

const CONTEXT = 3;

/** Split into lines without their terminators; a trailing newline does not create an empty last line. */
const lines = (text: string): string[] => {
  const out = text.split('\n');
  if (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out;
};

/** Line pairs that differ. Equal line counts (all codemods here rewrite within a line) compare pairwise; otherwise one block. */
function changedRanges(a: string[], b: string[]): { start: number; endA: number; endB: number }[] {
  if (a.length === b.length) {
    const out: { start: number; endA: number; endB: number }[] = [];
    for (let i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue;
      const last = out[out.length - 1];
      if (last && last.endA === i) { last.endA = i + 1; last.endB = i + 1; } else out.push({ start: i, endA: i + 1, endB: i + 1 });
    }
    return out;
  }
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return head === a.length && head === b.length ? [] : [{ start: head, endA: a.length - tail, endB: b.length - tail }];
}

/** A `git diff`-style unified diff of one file; empty string when the texts are equal. Paths use forward slashes. */
export function unifiedDiff(path: string, before: string, after: string): string {
  if (before === after) return '';
  const a = lines(before);
  const b = lines(after);
  // Ranges whose context windows overlap or touch belong to one hunk.
  const groups: { start: number; endA: number; endB: number }[][] = [];
  for (const r of changedRanges(a, b)) {
    const g = groups[groups.length - 1];
    const prev = g?.[g.length - 1];
    if (g && prev && r.start - prev.endA <= 2 * CONTEXT) g.push(r);
    else groups.push([r]);
  }
  const out = [`--- a/${path}`, `+++ b/${path}`];
  for (const g of groups) {
    const first = g[0] as { start: number; endA: number; endB: number };
    const last = g[g.length - 1] as { start: number; endA: number; endB: number };
    const from = Math.max(0, first.start - CONTEXT);
    const body: string[] = [];
    let cursor = from;
    let oldLen = 0;
    let newLen = 0;
    const context = (upTo: number): void => {
      for (; cursor < upTo; cursor++) { body.push(` ${a[cursor]}`); oldLen++; newLen++; }
    };
    for (const r of g) {
      context(r.start);
      for (const l of a.slice(r.start, r.endA)) { body.push(`-${l}`); oldLen++; }
      for (const l of b.slice(r.start, r.endB)) { body.push(`+${l}`); newLen++; }
      cursor = r.endA;
    }
    context(Math.min(a.length, last.endA + CONTEXT));
    // Pure insertion hunks anchor on the line before the insertion, as `diff -u` does.
    out.push(`@@ -${oldLen === 0 ? from : from + 1},${oldLen} +${newLen === 0 ? from : from + 1},${newLen} @@`, ...body);
  }
  return `${out.join('\n')}\n`;
}
