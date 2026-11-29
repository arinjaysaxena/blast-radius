// Semantic engine: type-check the project against the old and the new package version and keep what only the new one breaks.
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import type { CallSite } from '../model/types.js';
import { createPrograms, relPosix } from '../usage/project.js';
import type { LoadedProject } from '../usage/project.js';
import { resolveUsages, withoutOversized } from '../usage/resolve.js';
import { MAX_FILE_BYTES } from '../usage/scan.js';
import type { ResolveOptions } from '../usage/resolve.js';
import { createOverlayHost } from './host.js';

export interface UpgradeCheckOptions {
  pkg: string;
  oldDir: string;
  newDir: string;
  /** Files larger than this are left out, as in the usage scanner. */
  resolve?: Pick<ResolveOptions, 'maxBytes' | 'onSkip' | 'maxArgChars'>;
}

/** A diagnostic that exists with the new version but not with the old one, tied to the package usage it sits on. */
export interface SemanticFinding {
  /** Project-relative posix path. */
  file: string;
  line: number;
  column: number;
  endLine: number;
  /** TypeScript diagnostic code, e.g. 2339. */
  code: number;
  message: string;
  /** The package symbol the diagnostic is attributed to, e.g. `ZodError.errors`. */
  symbol: string;
  path: string;
  site: CallSite;
}

export interface UpgradeResult {
  findings: SemanticFinding[];
  /** Files that import the package and were type-checked as roots. */
  filesChecked: number;
  /** New diagnostics that touch no package usage and were therefore ignored. */
  unrelated: number;
  /** Call sites resolved against the old version (the baseline for attribution). */
  sites: CallSite[];
}

const posix = (p: string): string => p.replace(/\\/g, '/');
const isUserFile = (root: string, file: string): boolean => {
  const f = posix(file);
  return f.startsWith(`${root}/`) && !/\/node_modules\//.test(f) && !/\.d\.[cm]?ts$/.test(f);
};

interface Diag {
  file: string;
  start: number;
  line: number;
  column: number;
  endLine: number;
  code: number;
  message: string;
}

/** Semantic diagnostics of the project's own files, with rooted files limited to those that mention the package. */
function diagnosticsFor(project: LoadedProject, pkg: string, dir: string): { diags: Diag[]; roots: number } {
  const root = posix(project.root);
  const mentions = new Map<string, boolean>();
  const mentionsPkg = (file: string): boolean => {
    let v = mentions.get(file);
    if (v === undefined) {
      try {
        v = readFileSync(file, 'utf8').includes(pkg);
      } catch {
        v = false; // unreadable files surface as compiler diagnostics elsewhere
      }
      mentions.set(file, v);
    }
    return v;
  };
  const narrowed: LoadedProject = {
    ...project,
    configs: project.configs.map((c) => ({ ...c, fileNames: c.fileNames.filter(mentionsPkg) })),
    fileNames: project.fileNames.filter(mentionsPkg),
  };
  const out: Diag[] = [];
  const seen = new Set<string>();
  for (const { program } of createPrograms(narrowed, (opts) => createOverlayHost(opts, { pkg, packageDir: dir }))) {
    for (const sf of program.getSourceFiles()) {
      if (!isUserFile(root, sf.fileName)) continue;
      for (const d of program.getSemanticDiagnostics(sf)) {
        if (d.start === undefined || d.file === undefined || d.category !== ts.DiagnosticCategory.Error) continue;
        const key = `${sf.fileName}:${d.start}:${d.code}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const a = sf.getLineAndCharacterOfPosition(d.start);
        const b = sf.getLineAndCharacterOfPosition(d.start + (d.length ?? 0));
        out.push({
          file: sf.fileName, start: d.start, line: a.line + 1, column: a.character + 1, endLine: b.line + 1,
          code: d.code, message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
        });
      }
    }
  }
  return { diags: out, roots: narrowed.fileNames.length };
}

/** Closest site on the diagnostic's lines, preferring one at or before the diagnostic and the most specific member path. */
function attribute(d: Diag, sites: CallSite[]): CallSite | undefined {
  const candidates = sites.filter((s) => s.line >= d.line && s.line <= d.endLine);
  if (!candidates.length) return undefined;
  const before = (s: CallSite): boolean => s.line < d.line || (s.line === d.line && s.column <= d.column);
  const ranked = [...candidates].sort((a, b) => {
    const ba = before(a) ? 0 : 1;
    const bb = before(b) ? 0 : 1;
    if (ba !== bb) return ba - bb;
    // Among preceding sites take the nearest; among later ones the earliest.
    const da = (a.line - d.line) * 10_000 + (a.column - d.column);
    const db = (b.line - d.line) * 10_000 + (b.column - d.column);
    if (ba === 0 && da !== db) return db - da;
    if (ba === 1 && da !== db) return da - db;
    return (b.path ?? b.symbol).length - (a.path ?? a.symbol).length;
  });
  return ranked[0];
}

/**
 * Compile the project twice, with `pkg` resolving to `oldDir` and then to `newDir`, and report the diagnostics that
 * appear only with the new version and sit on a line that uses the package.
 */
export function checkUpgrade(loaded: LoadedProject, opts: UpgradeCheckOptions): UpgradeResult {
  const project = withoutOversized(loaded, opts.resolve?.maxBytes ?? MAX_FILE_BYTES, opts.resolve?.onSkip);
  const root = posix(project.root);
  const before = diagnosticsFor(project, opts.pkg, opts.oldDir);
  const after = diagnosticsFor(project, opts.pkg, opts.newDir);
  const known = new Set(before.diags.map((d) => `${d.file}:${d.start}:${d.code}`));
  const added = after.diags.filter((d) => !known.has(`${d.file}:${d.start}:${d.code}`));

  const sites = resolveUsages(project, opts.pkg, {
    ...opts.resolve,
    packageDirs: [opts.oldDir],
    host: (o) => createOverlayHost(o, { pkg: opts.pkg, packageDir: opts.oldDir }),
  });
  const byFile = new Map<string, CallSite[]>();
  for (const s of sites) byFile.set(s.file, [...(byFile.get(s.file) ?? []), s]);

  const findings: SemanticFinding[] = [];
  let unrelated = 0;
  for (const d of added) {
    const rel = relPosix(root, d.file);
    const site = attribute(d, byFile.get(rel) ?? []);
    if (!site) {
      unrelated++;
      continue;
    }
    findings.push({
      file: rel, line: d.line, column: d.column, endLine: d.endLine, code: d.code, message: d.message,
      symbol: site.symbol, path: site.path ?? site.symbol, site,
    });
  }
  findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column || a.code - b.code);
  return { findings, filesChecked: after.roots, unrelated, sites };
}
