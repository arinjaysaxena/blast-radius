import { Marked, type Tokens } from 'marked';

export interface Sections {
  /** Everything before the first `##` heading, without the `#` title line. */
  intro: string;
  /** Body of each `##` section by its title, in document order. Fenced code is never mistaken for a heading. */
  sections: Map<string, string>;
}

/** Split a Markdown document at its level-2 headings. */
export function splitSections(md: string): Sections {
  const intro: string[] = [];
  const sections = new Map<string, string[]>();
  let current: string[] = intro;
  let fence = '';
  for (const line of md.split('\n')) {
    const marker = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = '';
    }
    const heading = fence ? null : /^## (.+?)\s*$/.exec(line);
    if (heading?.[1]) {
      current = [];
      sections.set(heading[1], current);
      continue;
    }
    if (!fence && /^# /.test(line) && current === intro) continue;
    current.push(line);
  }
  return { intro: intro.join('\n').trim(), sections: new Map([...sections].map(([k, v]) => [k, v.join('\n').trim()])) };
}

export const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const slugify = (s: string): string => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Rewrites a link target; return the argument unchanged to keep it. */
export type LinkRewriter = (href: string) => string;

/** Render Markdown to HTML with anchored headings and rewritten relative links. */
export function renderMarkdown(md: string, rewrite: LinkRewriter = (h) => h): string {
  const marked = new Marked({ gfm: true });
  marked.use({
    walkTokens(token) {
      if (token.type === 'link') {
        const link = token as Tokens.Link;
        link.href = rewrite(link.href);
      }
    },
    renderer: {
      heading({ tokens, depth }) {
        const text = this.parser.parseInline(tokens);
        const id = slugify(text);
        return `<h${depth} id="${id}"><a class="anchor" href="#${id}">${text}</a></h${depth}>\n`;
      },
    },
  });
  return marked.parse(md, { async: false });
}
