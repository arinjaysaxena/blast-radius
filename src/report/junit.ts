// JUnit XML: findings become test cases so any CI that renders test reports (GitLab, Jenkins, CircleCI, Azure
// Pipelines, Buildkite) shows an upgrade's fallout without a SARIF or annotation integration.
import type { Report } from '../model/types.js';
import { messageOf } from './sarif.js';

/** Escape text for XML content and attribute values, dropping characters XML 1.0 cannot represent. */
export function escapeXml(s: string): string {
  return s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

interface Case {
  classname: string;
  name: string;
  /** `failure` marks the build as failed in most CIs; `skipped` shows as a warning; no outcome is a pass. */
  outcome?: { tag: 'failure' | 'skipped'; type: string; message: string };
}

const forwardSlashes = (file: string): string => file.split(/[\\/]+/).filter((p) => p && p !== '.').join('/');

function casesOf(report: Report): Case[] {
  const cases: Case[] = report.findings.map((f) => ({
    classname: forwardSlashes(f.file),
    name: `${f.path} (line ${f.line}, column ${f.column})`,
    outcome: {
      tag: f.severity === 'breaking' ? 'failure' : 'skipped',
      type: f.semantic ? `TS${f.semantic.code}` : f.severity,
      message: messageOf(f, report),
    },
  }));
  for (const t of report.transitive ?? []) {
    if (t.breaking.length === 0) continue;
    const names = t.breaking.map((c) => c.name).join(', ');
    cases.push({
      classname: 'dependencies',
      name: `${t.dependency} ${t.from} → ${t.to}`,
      outcome: { tag: 'failure', type: 'transitive', message: `changes ${t.breaking.length} type${t.breaking.length === 1 ? '' : 's'} that ${report.package ?? 'the package'} exposes: ${names}` },
    });
  }
  if (cases.length === 0) cases.push({ classname: 'blast-radius', name: 'no findings' });
  return cases;
}

/** One test suite for the upgrade; breaking findings fail, deprecations are skipped (a warning), a clean report passes. */
export function renderJunit(report: Report): string {
  const cases = casesOf(report);
  const failures = cases.filter((c) => c.outcome?.tag === 'failure').length;
  const skipped = cases.filter((c) => c.outcome?.tag === 'skipped').length;
  const suite = `${report.package ?? 'package'} ${report.from} → ${report.to}`;
  const counts = `tests="${cases.length}" failures="${failures}" errors="0" skipped="${skipped}"`;
  const body = cases.map((c) => {
    const head = `    <testcase classname="${escapeXml(c.classname)}" name="${escapeXml(c.name)}" time="0"`;
    if (!c.outcome) return `${head}/>`;
    const { tag, type, message } = c.outcome;
    const detail = tag === 'failure' ? `>${escapeXml(message)}</failure>` : '/>';
    return `${head}>\n      <${tag} message="${escapeXml(message)}" type="${escapeXml(type)}"${detail}\n    </testcase>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="blast-radius" ${counts} time="0">`,
    `  <testsuite name="${escapeXml(suite)}" ${counts} time="0">`,
    ...body,
    '  </testsuite>',
    '</testsuites>',
    '',
  ].join('\n');
}
