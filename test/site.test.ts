import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_URL, buildSite, linkRewriter } from '../scripts/site/build.js';
import { STUDIES } from '../scripts/site/studies.js';
import { renderMarkdown, slugify, splitSections } from '../scripts/site/markdown.js';
import { tmpDir } from './helpers.js';

const ROOT = resolve(import.meta.dirname, '..');

describe('splitSections', () => {
  it('separates the intro from level-2 sections and ignores headings inside code fences', () => {
    const md = ['# Title', 'intro line', '## One', 'a', '```sh', '## not a heading', '```', '## Two', 'b'].join('\n');
    const { intro, sections } = splitSections(md);
    expect(intro).toBe('intro line');
    expect([...sections.keys()]).toEqual(['One', 'Two']);
    expect(sections.get('One')).toBe('a\n```sh\n## not a heading\n```');
    expect(sections.get('Two')).toBe('b');
  });
});

describe('renderMarkdown', () => {
  it('anchors headings with stable slugs and escapes code', () => {
    const html = renderMarkdown('## How it works\n\n`a<b`\n');
    expect(html).toContain('<h2 id="how-it-works"><a class="anchor" href="#how-it-works">How it works</a></h2>');
    expect(html).toContain('<code>a&lt;b</code>');
    expect(slugify('GitHub Action')).toBe('github-action');
  });

  it('rewrites link targets through the callback', () => {
    expect(renderMarkdown('[x](docs/a.md)', (h) => `/${h}`)).toContain('href="/docs/a.md"');
  });
});

describe('linkRewriter', () => {
  it('maps repository documents to site pages and other files to the repository', () => {
    const top = linkRewriter('usage.html');
    expect(top('docs/json-schema.md')).toBe('json-schema.html');
    expect(top('docs/DESIGN.md#architecture')).toBe('design.html#architecture');
    expect(top('PLAN.md')).toBe(`${REPO_URL}/blob/main/PLAN.md`);
    expect(top('https://example.com/x')).toBe('https://example.com/x');
    expect(top('#local')).toBe('#local');
    expect(linkRewriter('case-studies/x.html')('docs/DESIGN.md')).toBe('../design.html');
  });
});

describe('buildSite', () => {
  const outDir = tmpDir('br-site-');
  const built = buildSite({ root: ROOT, outDir, studies: STUDIES });

  it('renders every page, with the case-study reports produced by the real CLI', async () => {
    const { pages, cases } = await built;
    expect(pages).toEqual([
      'action.html',
      'case-studies/index.html',
      'case-studies/kit-major-upgrade.html',
      'case-studies/monorepo-workspaces.html',
      'case-studies/preview-the-codemod.html',
      'design.html',
      'how-it-works.html',
      'index.html',
      'json-schema.html',
      'usage.html',
    ]);
    expect(cases).toHaveLength(STUDIES.filter((s) => !s.registry).length);
    const html = readFileSync(join(outDir, 'case-studies/kit-major-upgrade.html'), 'utf8');
    expect(html).toContain('kit 1.0.0 → 2.0.0');
    expect(html).toContain('renamed to &quot;fetchUsers&quot;');
    expect(html).not.toContain('\u001b['); // no ANSI colour in the published reports
    const fix = readFileSync(join(outDir, 'case-studies/preview-the-codemod.html'), 'utf8');
    expect(fix).toContain('--project test/fixtures/projects/ts-app --fix');
    expect(fix).toContain('+import { Store, fetchUsers, fine');
    expect(fix).toContain('--fix: 2 edits in 1 file; re-run with --write to apply');
    const mono = readFileSync(join(outDir, 'case-studies/monorepo-workspaces.html'), 'utf8');
    expect(mono).toContain('packages/app/src/index.ts:1:10');
    expect(mono).not.toContain('packages/web/src');
    expect(readFileSync(join(outDir, 'usage.html'), 'utf8')).toContain('usage: blast-radius &lt;old&gt; &lt;new&gt; [options]');
  });

  it('only links to pages and anchors that exist', async () => {
    const { pages } = await built;
    const ids = new Map<string, Set<string>>();
    for (const p of pages) {
      const html = readFileSync(join(outDir, p), 'utf8');
      ids.set(p, new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1] ?? '')));
    }
    const broken: string[] = [];
    for (const p of pages) {
      const html = readFileSync(join(outDir, p), 'utf8');
      for (const [, href = ''] of html.matchAll(/ href="([^"]*)"/g)) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(href)) continue;
        const [file = '', hash] = href.split('#');
        const target = file ? join(dirname(p), file).split('\\').join('/') : p;
        if (!existsSync(join(outDir, target)) || !statSync(join(outDir, target)).isFile()) broken.push(`${p} -> ${href}`);
        else if (hash && !ids.get(target)?.has(hash)) broken.push(`${p} -> ${href} (no anchor)`);
      }
    }
    expect(broken).toEqual([]);
  });

  it('gives every page a title, a viewport and the shared navigation', async () => {
    const { pages } = await built;
    for (const p of pages) {
      const html = readFileSync(join(outDir, p), 'utf8');
      expect(html, p).toMatch(/<title>[^<]+ · blast-radius<\/title>/);
      expect(html, p).toContain('name="viewport"');
      expect(html, p).toContain('class="brand"');
    }
    expect(readdirSync(outDir)).toContain('.nojekyll');
  });

  it('fails loudly when a README section the site is built from disappears', async () => {
    const root = tmpDir('br-site-root-');
    const { writeTree } = await import('./helpers.js');
    writeTree(root, { 'README.md': '# x\n\n## Install\n\nhi\n', 'docs/json-schema.md': '# j\n', 'docs/DESIGN.md': '# d\n' });
    await expect(buildSite({ root, outDir: tmpDir('br-site-out-'), studies: [] })).rejects.toThrow(/no "## Usage" section/);
  });
});
