// SARIF 2.1.0 renderer so findings show up as code-scanning annotations.
import { createHash } from 'node:crypto';
import type { Finding, Report } from '../model/types.js';

export const SARIF_VERSION = '2.1.0';
const SARIF_SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json';

export interface SarifOptions {
  /** Project directory relative to the repository root, so annotations land on the right files (default: the root). */
  uriPrefix?: string;
  toolVersion?: string;
}

interface Rule {
  id: string;
  name: string;
  shortDescription: { text: string };
  fullDescription: { text: string };
  defaultConfiguration: { level: 'error' | 'warning' };
  help: { text: string };
}

const RULES: Rule[] = [
  {
    id: 'BR001',
    name: 'BreakingApiChange',
    shortDescription: { text: 'Call site uses an API that changes incompatibly in the upgrade' },
    fullDescription: { text: 'The structural API diff found a breaking change to a symbol that this code uses.' },
    defaultConfiguration: { level: 'error' },
    help: { text: 'Adapt the call site to the new API before upgrading, or pin the previous version.' },
  },
  {
    id: 'BR002',
    name: 'UpgradeTypeError',
    shortDescription: { text: 'Code no longer type-checks against the new version' },
    fullDescription: { text: 'Compiling the project against the new package version produces a diagnostic that the old version does not.' },
    defaultConfiguration: { level: 'error' },
    help: { text: 'Fix the reported type error; the message is the TypeScript diagnostic produced by the new version.' },
  },
  {
    id: 'BR003',
    name: 'DeprecatedApi',
    shortDescription: { text: 'Call site uses an API that the new version deprecates' },
    fullDescription: { text: 'The new version marks a symbol this code uses as @deprecated.' },
    defaultConfiguration: { level: 'warning' },
    help: { text: 'Migrate to the replacement named in the deprecation message.' },
  },
];

function ruleOf(f: Finding): string {
  if (f.semantic) return 'BR002';
  return f.severity === 'breaking' ? 'BR001' : 'BR003';
}

export function messageOf(f: Finding, report: Report): string {
  const subject = `\`${f.path}\` from ${report.package ?? 'the package'} ${report.from} → ${report.to}`;
  const parts: string[] = [];
  if (f.semantic) parts.push(`TS${f.semantic.code}: ${f.semantic.message.split('\n')[0] ?? ''}`);
  const s = f.structural;
  if (s) {
    parts.push(...s.reasons.slice(0, 2));
    if (s.deprecated) parts.push(`Deprecated: ${s.deprecated}`);
    if (s.renamedTo) parts.push(`Renamed to ${s.renamedTo}.`);
  }
  return `${subject}: ${parts.filter(Boolean).join(' ') || f.severity}`;
}

const toUri = (file: string, prefix: string): string => {
  const parts = `${prefix}/${file}`.split(/[\\/]+/).filter((p) => p && p !== '.');
  return parts.map(encodeURIComponent).join('/');
};

/** Stable across runs and line shifts of unrelated code: identifies a finding by what it is and where it is. */
const fingerprint = (f: Finding, report: Report): string =>
  createHash('sha256').update([report.package, report.from, report.to, f.file, f.path, f.severity, f.semantic?.code ?? ''].join('\0')).digest('hex').slice(0, 32);

export function buildSarif(report: Report, opts: SarifOptions = {}): object {
  const prefix = opts.uriPrefix ?? '';
  const used = new Set(report.findings.map(ruleOf));
  const rules = RULES.filter((r) => used.has(r.id));
  return {
    $schema: SARIF_SCHEMA,
    version: SARIF_VERSION,
    runs: [
      {
        tool: {
          driver: {
            name: 'blast-radius',
            ...(opts.toolVersion ? { version: opts.toolVersion } : {}),
            informationUri: 'https://github.com/arinjaysaxena/blast-radius',
            rules,
          },
        },
        originalUriBaseIds: { '%SRCROOT%': { description: { text: 'The repository root.' } } },
        properties: { package: report.package, from: report.from, to: report.to },
        results: report.findings.map((f) => {
          const id = ruleOf(f);
          return {
            ruleId: id,
            ruleIndex: rules.findIndex((r) => r.id === id),
            level: f.severity === 'breaking' ? 'error' : 'warning',
            message: { text: messageOf(f, report) },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: toUri(f.file, prefix), uriBaseId: '%SRCROOT%' },
                  region: { startLine: f.line, startColumn: f.column },
                },
              },
            ],
            partialFingerprints: { 'blastRadius/v1': fingerprint(f, report) },
            properties: { symbol: f.symbol, path: f.path, engines: f.engines },
          };
        }),
      },
    ],
  };
}

export const renderSarif = (report: Report, opts: SarifOptions = {}): string => `${JSON.stringify(buildSarif(report, opts), null, 2)}\n`;
