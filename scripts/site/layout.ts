import { escapeHtml } from './markdown.js';

export interface NavItem {
  href: string;
  label: string;
}

const CSS = `
:root{--bg:#fff;--fg:#1b1f24;--muted:#59636e;--border:#d1d9e0;--accent:#0b5cad;--code:#f3f5f7;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#0e1116;--fg:#e6e9ee;--muted:#9aa4b0;--border:#2b323b;--accent:#6cb0ff;--code:#171c23;--bad:#ff8a80}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
header{border-bottom:1px solid var(--border);padding:12px 16px}
header nav{max-width:60rem;margin:0 auto;display:flex;flex-wrap:wrap;gap:4px 18px;align-items:baseline}
header .brand{font-weight:700;margin-right:auto;color:var(--fg);text-decoration:none}
header a{color:var(--muted);text-decoration:none}
header a[aria-current=page]{color:var(--fg);font-weight:600}
main{max-width:60rem;margin:0 auto;padding:24px 16px 64px}
a{color:var(--accent)}
h1,h2,h3{line-height:1.25}
h2{margin-top:2em;border-bottom:1px solid var(--border);padding-bottom:.2em}
.anchor{color:inherit;text-decoration:none}
blockquote{margin:1em 0;padding:0 1em;border-left:4px solid var(--border);color:var(--muted)}
pre{background:var(--code);border:1px solid var(--border);border-radius:6px;padding:12px 14px;overflow-x:auto;line-height:1.45}
code{background:var(--code);border-radius:4px;padding:.1em .3em;font:.9em ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
pre code{background:none;padding:0}
table{border-collapse:collapse;display:block;overflow-x:auto;max-width:100%}
th,td{border:1px solid var(--border);padding:6px 10px;text-align:left;vertical-align:top}
footer{max-width:60rem;margin:0 auto;padding:0 16px 32px;color:var(--muted);font-size:.9em}
.cmd::before{content:"$ ";color:var(--muted)}
.cards{list-style:none;padding:0;display:grid;gap:12px}
.cards li{border:1px solid var(--border);border-radius:8px;padding:12px 16px}
`;

export interface PageInput {
  title: string;
  /** Path of this page relative to the site root, used to mark the current nav item. */
  path: string;
  body: string;
  description?: string;
}

/** Wrap a rendered body in the shared layout. `nav` hrefs are relative to the site root. */
export function layout(page: PageInput, nav: NavItem[], siteName: string): string {
  const depth = page.path.split('/').length - 1;
  const up = '../'.repeat(depth);
  const links = nav
    .map((n) => `<a href="${up}${n.href}"${n.href === page.path ? ' aria-current="page"' : ''}>${escapeHtml(n.label)}</a>`)
    .join('');
  const desc = page.description ? `<meta name="description" content="${escapeHtml(page.description)}">` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(page.title)} · ${escapeHtml(siteName)}</title>
${desc}
<style>${CSS}</style>
</head>
<body>
<header><nav><a class="brand" href="${up}index.html">${escapeHtml(siteName)}</a>${links}</nav></header>
<main>
${page.body}
</main>
<footer>Built from the repository's README, docs and fixtures by <code>npm run docs:build</code>.</footer>
</body>
</html>
`;
}
