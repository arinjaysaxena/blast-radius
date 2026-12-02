import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PackageResolver } from '../../src/registry/index.js';
import { USAGE } from '../../src/cli/index.js';
import { type CaseResult, type CaseStudy, runCase } from './cases.js';
import { type NavItem, layout } from './layout.js';
import { escapeHtml, renderMarkdown, splitSections } from './markdown.js';

export const REPO_URL = 'https://github.com/arinjaysaxena/blast-radius';
const SITE_NAME = 'blast-radius';

export interface SiteOptions {
  /** Repository root holding README.md, docs/ and the case-study inputs. */
  root: string;
  /** Output directory, created as needed. */
  outDir: string;
  studies: CaseStudy[];
  /** Build the case studies that fetch real packages from the npm registry; without it they are left out. */
  registry?: boolean;
  /** Resolver for the registry case studies (defaults to the registry client and its cache). */
  resolver?: PackageResolver;
}

export interface SiteResult {
  /** Paths of the written pages relative to `outDir`, sorted. */
  pages: string[];
  cases: CaseResult[];
}

const NAV: NavItem[] = [
  { href: 'index.html', label: 'Overview' },
  { href: 'usage.html', label: 'Usage' },
  { href: 'action.html', label: 'GitHub Action' },
  { href: 'how-it-works.html', label: 'How it works' },
  { href: 'case-studies/index.html', label: 'Case studies' },
  { href: 'json-schema.html', label: 'JSON schema' },
  { href: 'design.html', label: 'Design' },
];

/** Targets of repository links that become pages of the site (relative to the site root). */
const SITE_LINKS: Record<string, string> = {
  'docs/json-schema.md': 'json-schema.html',
  'docs/DESIGN.md': 'design.html',
};

/** Link rewriter for a page at `path`: repo documents map to site pages or the repository, other relative links go to the repository. */
export function linkRewriter(path: string): (href: string) => string {
  const up = '../'.repeat(path.split('/').length - 1);
  return (href) => {
    if (/^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(href)) return href;
    const [file = '', hash] = href.replace(/^\.\//, '').split('#');
    const suffix = hash ? `#${hash}` : '';
    const page = SITE_LINKS[file];
    if (page) return `${up}${page}${suffix}`;
    return `${REPO_URL}/blob/main/${file}${suffix}`;
  };
}

function section(sections: Map<string, string>, title: string, file: string): string {
  const body = sections.get(title);
  if (body === undefined) throw new Error(`${file} has no "## ${title}" section; the docs site is built from it`);
  return `## ${title}\n\n${body}`;
}

function caseBody(r: CaseResult): string {
  const s = r.study;
  const report = ['```text', `$ ${r.command}`, '', r.output, '```'].join('\n');
  return `# ${s.title}\n\n${s.intro.trim()}\n\n${report}\n\n${s.takeaways.trim()}\n`;
}

function caseIndexBody(cases: CaseResult[]): string {
  const items = cases
    .map((r) => `<li><strong><a href="${escapeHtml(r.study.id)}.html">${escapeHtml(r.study.title)}</a></strong>${renderMarkdown(r.study.summary)}</li>`)
    .join('\n');
  const intro = renderMarkdown(
    'Every report on these pages is produced by the real CLI when the site is built. Nothing here is typed in by hand: the reports run against packages and projects checked into the repository, or against the exact versions published on npm where a study says so.',
  );
  return `<h1>Case studies</h1>\n${intro}<ul class="cards">\n${items}\n</ul>`;
}

/** Build the whole site. Deterministic: the same repository state produces the same files. */
export async function buildSite(opts: SiteOptions): Promise<SiteResult> {
  const readme = splitSections(readFileSync(join(opts.root, 'README.md'), 'utf8'));
  const written: string[] = [];
  const write = (path: string, html: string): void => {
    const full = join(opts.outDir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, html);
    written.push(path);
  };
  const page = (path: string, title: string, md: string, description?: string): void => {
    write(path, layout({ title, path, body: renderMarkdown(md, linkRewriter(path)), ...(description ? { description } : {}) }, NAV, SITE_NAME));
  };

  const tagline = /^>\s*(.+)$/m.exec(readme.intro)?.[1];
  page('index.html', 'Overview', `# blast-radius\n\n${readme.intro}\n\n${section(readme.sections, 'Install', 'README.md')}`, tagline);
  page(
    'usage.html',
    'Usage',
    `${section(readme.sections, 'Usage', 'README.md')}\n\n### Help output\n\n\`\`\`text\n${USAGE.trimEnd()}\n\`\`\``,
  );
  page('action.html', 'GitHub Action', section(readme.sections, 'GitHub Action', 'README.md'));
  page('how-it-works.html', 'How it works', `${section(readme.sections, 'How it works', 'README.md')}\n\n${section(readme.sections, 'Benchmarks', 'README.md')}`);
  page('json-schema.html', 'JSON schema', readFileSync(join(opts.root, 'docs/json-schema.md'), 'utf8'));
  page('design.html', 'Design', readFileSync(join(opts.root, 'docs/DESIGN.md'), 'utf8'));

  const cases: CaseResult[] = [];
  for (const study of opts.studies) {
    if (study.registry && !opts.registry) continue;
    cases.push(await runCase(study, opts.root, study.registry ? opts.resolver : undefined));
  }
  for (const r of cases) page(`case-studies/${r.study.id}.html`, r.study.title, caseBody(r));
  write('case-studies/index.html', layout({ title: 'Case studies', path: 'case-studies/index.html', body: caseIndexBody(cases) }, NAV, SITE_NAME));
  write('.nojekyll', '');
  return { pages: written.filter((p) => p.endsWith('.html')).sort(), cases };
}
