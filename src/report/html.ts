// Self-contained HTML report: one file, no network, sortable change table and inline code frames for findings.
import type { Finding, Report } from '../model/types.js';
import { noteSource, notedChanges } from './notes.js';
import { transitiveTitle, transitiveVia, transitiveView } from './transitive.js';

export interface HtmlOptions {
  /** Source text of a project file (path as in the report); enables inline code frames. */
  source?: (file: string) => string | undefined;
  /** Lines of context around each finding. */
  context?: number;
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

const PROVENANCE: Record<string, string> = {
  'structural,semantic': 'type-check + API diff',
  semantic: 'type-check',
  structural: 'API diff',
};

const STYLE = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1f2328;--muted:#656d76;--line:#d0d7de;--bad:#cf222e;--warn:#9a6700;--ok:#1a7f37;--code:#f6f8fa}
@media(prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--muted:#8d96a0;--line:#30363d;--bad:#ff7b72;--warn:#d29922;--ok:#3fb950;--code:#161b22}}
body{margin:0 auto;max-width:72rem;padding:1.5rem 1rem;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
h1{font-size:1.5rem;margin:0 0 .25rem}h2{font-size:1.15rem;margin:2rem 0 .5rem}
code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.85rem}
.muted{color:var(--muted)}.bad{color:var(--bad)}.warn{color:var(--warn)}.ok{color:var(--ok)}
.summary{display:flex;flex-wrap:wrap;gap:.75rem;margin:1rem 0}
.card{border:1px solid var(--line);border-radius:6px;padding:.5rem .9rem}.card b{display:block;font-size:1.3rem}
table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid var(--line);padding:.35rem .6rem;text-align:left;vertical-align:top}
th[data-sort]{cursor:pointer;user-select:none}th[data-sort]:hover{text-decoration:underline}
pre{background:var(--code);border:1px solid var(--line);border-radius:6px;padding:.5rem .75rem;overflow-x:auto;margin:.4rem 0}
pre .hit{background:rgba(207,34,46,.15);display:block}
.finding{margin:1rem 0}
blockquote{margin:.25rem 0 .25rem 1rem;padding-left:.75rem;border-left:3px solid #8884}`;

const SCRIPT = `
for(const th of document.querySelectorAll('th[data-sort]')){th.addEventListener('click',()=>{
const t=th.closest('table'),body=t.tBodies[0],i=[...th.parentNode.children].indexOf(th);
const dir=th.dataset.dir==='asc'?-1:1;th.dataset.dir=dir===1?'asc':'desc';
[...body.rows].sort((a,b)=>dir*a.cells[i].textContent.localeCompare(b.cells[i].textContent,undefined,{numeric:true})).forEach(r=>body.appendChild(r));
});}`;

function frame(f: Finding, source: string, context: number): string {
  const lines = source.split(/\r?\n/);
  if (f.line < 1 || f.line > lines.length) return '';
  const from = Math.max(1, f.line - context);
  const to = Math.min(lines.length, f.line + context);
  const width = String(to).length;
  const rows: string[] = [];
  for (let n = from; n <= to; n++) {
    const text = `${String(n).padStart(width)} │ ${escapeHtml(lines[n - 1] ?? '')}`;
    rows.push(n === f.line ? `<span class="hit">${text}</span>` : `<span>${text}</span>`);
  }
  return `<pre>${rows.join('\n')}</pre>`;
}

function findingHtml(f: Finding, opts: HtmlOptions): string {
  const cls = f.severity === 'breaking' ? 'bad' : 'warn';
  const mark = f.severity === 'breaking' ? '✖' : '⚠';
  const detail = f.semantic ? `TS${f.semantic.code}: ${f.semantic.message.split('\n')[0] ?? ''}` : (f.structural?.reasons[0] ?? f.structural?.deprecated ?? '');
  const source = opts.source?.(f.file);
  return [
    '<div class="finding">',
    `<div><span class="${cls}">${mark} ${escapeHtml(f.severity)}</span> <code>${escapeHtml(`${f.file}:${f.line}:${f.column}`)}</code> <code>${escapeHtml(f.path)}</code> <span class="muted">(${escapeHtml(PROVENANCE[f.engines.join(',')] ?? f.engines.join(' + '))})</span></div>`,
    detail ? `<div class="muted">${escapeHtml(detail)}</div>` : '',
    source === undefined ? '' : frame(f, source, opts.context ?? 2),
    '</div>',
  ].filter(Boolean).join('\n');
}

/** Render a complete HTML document for `report`. All report text is escaped. */
export function renderHtml(report: Report, opts: HtmlOptions = {}): string {
  const s = report.summary;
  const title = `blast-radius: ${report.package ?? 'package'} ${report.from} → ${report.to}`;
  const card = (n: number, label: string, cls = ''): string => `<div class="card"><b class="${cls}">${n}</b>${escapeHtml(label)}</div>`;
  const body: string[] = [
    `<h1>${escapeHtml(title)}</h1>`,
    `<div class="muted">${s.total} API ${s.total === 1 ? 'change' : 'changes'}${report.scanned ? `, ${s.callSites} affected call ${s.callSites === 1 ? 'site' : 'sites'}` : ''}</div>`,
    '<div class="summary">',
    card(s.breaking, 'breaking', s.breaking ? 'bad' : 'ok'),
    card(s.added, 'added'),
    card(s.removed, 'removed'),
    card(s.renamed, 'renamed'),
    card(s.changed, 'changed'),
    ...(report.scanned ? [card(s.findings, 'findings'), card(s.confirmed, 'confirmed by type-check', s.confirmed ? 'bad' : '')] : []),
    '</div>',
  ];
  if (report.findings.length) {
    body.push('<h2>Findings in your code</h2>', ...report.findings.map((f) => findingHtml(f, opts)));
  } else if (report.scanned) {
    body.push('<h2>Findings in your code</h2>', '<p class="ok">None of your call sites use a changed API.</p>');
  }
  const views = transitiveView(report);
  if (views.length) {
    body.push('<h2>Breaking changes in dependencies exposed by its types</h2>');
    for (const { impact, shown, hidden } of views) {
      body.push(`<div class="finding"><div><span class="bad">✖</span> <code>${escapeHtml(transitiveTitle(impact))}</code></div><div class="muted">${escapeHtml(transitiveVia(impact))}</div><ul>`);
      for (const c of shown) body.push(`<li><code>${escapeHtml(c.name)}</code> ${escapeHtml(c.reasons[0] ?? c.change)}</li>`);
      if (hidden) body.push(`<li class="muted">… and ${hidden} more</li>`);
      body.push('</ul></div>');
    }
  }
  const { shown: noted, hidden } = notedChanges(report);
  if (noted.length) {
    body.push('<h2>Release notes</h2>');
    for (const { change, notes } of noted) {
      body.push(`<div class="finding"><code>${escapeHtml(change.name)}</code>`);
      for (const n of notes) body.push(`<blockquote><span class="muted">${escapeHtml(noteSource(n))}</span> ${escapeHtml(n.text)}</blockquote>`);
      body.push('</div>');
    }
    if (hidden) body.push(`<p class="muted">… and ${hidden} more ${hidden === 1 ? 'change' : 'changes'} with notes</p>`);
  }
  body.push('<h2>All API changes</h2>');
  if (!report.changes.length) body.push('<p>No public API changes detected.</p>');
  else {
    body.push('<table><thead><tr><th data-sort>Symbol</th><th data-sort>Change</th><th data-sort>Impact</th><th>Detail</th></tr></thead><tbody>');
    for (const c of report.changes) {
      const detail = c.reasons.length ? c.reasons.join('; ') : c.change === 'added' ? 'new export' : (c.deprecated ?? '');
      body.push(`<tr><td><code>${escapeHtml(c.name)}</code></td><td>${c.change}</td><td class="${c.breaking ? 'bad' : 'ok'}">${c.breaking ? 'breaking' : 'compatible'}</td><td>${escapeHtml(detail)}</td></tr>`);
    }
    body.push('</tbody></table>');
  }
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>\n${body.join('\n')}\n<script>${SCRIPT}</script></body></html>\n`;
}
