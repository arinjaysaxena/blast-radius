// Lockfile parsing and diffing: which direct dependencies did a pull request bump?
import { parse as parseYaml } from 'yaml';

export type LockfileKind = 'npm' | 'pnpm' | 'yarn';

export const LOCKFILES: readonly { file: string; kind: LockfileKind }[] = [
  { file: 'package-lock.json', kind: 'npm' },
  { file: 'pnpm-lock.yaml', kind: 'pnpm' },
  { file: 'yarn.lock', kind: 'yarn' },
];

/** The slice of a `package.json` that decides which dependencies are direct. */
export interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

export interface Bump {
  name: string;
  from: string;
  to: string;
  /** True when the package is only a devDependency. */
  dev: boolean;
}

export class LockfileError extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** Names of the direct dependencies with the ranges the manifest declares. */
export function directRanges(manifest: Manifest): Map<string, string> {
  const out = new Map<string, string>();
  for (const group of [manifest.optionalDependencies, manifest.devDependencies, manifest.dependencies]) {
    for (const [name, range] of Object.entries(group ?? {})) out.set(name, range);
  }
  return out;
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new LockfileError(`${what} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Resolved version of every package in an npm lockfile (v1 `dependencies`, v2/v3 `packages`) that sits at the top level. */
function npmVersions(text: string): Map<string, string> {
  const doc = parseJson(text, 'package-lock.json');
  const out = new Map<string, string>();
  if (!isRecord(doc)) throw new LockfileError('package-lock.json has an unexpected shape');
  const packages = doc['packages'];
  if (isRecord(packages)) {
    for (const [key, entry] of Object.entries(packages)) {
      const prefix = 'node_modules/';
      if (!key.startsWith(prefix) || key.indexOf(prefix, prefix.length) !== -1 || !isRecord(entry)) continue;
      const version = str(entry['version']);
      if (version && !entry['link']) out.set(key.slice(prefix.length), version);
    }
    return out;
  }
  const deps = doc['dependencies'];
  if (isRecord(deps)) {
    for (const [name, entry] of Object.entries(deps)) {
      const version = isRecord(entry) ? str(entry['version']) : undefined;
      if (version) out.set(name, version);
    }
  }
  return out;
}

/** `4.17.21(react@18.0.0)`, `/lodash/4.17.21_peer`, `lodash@4.17.21` → `4.17.21`; `link:` and `file:` stay unresolved. */
export function cleanPnpmVersion(raw: string, name: string): string | undefined {
  let v = raw.replace(/\(.*$/, '');
  if (/^(link|file|workspace):/.test(v)) return undefined;
  if (v.startsWith(`${name}@`)) v = v.slice(name.length + 1);
  else if (v.startsWith(`/${name}/`)) v = v.slice(name.length + 2);
  v = v.replace(/_.*$/, '');
  return /^\d/.test(v) ? v : undefined;
}

function pnpmVersions(text: string): Map<string, string> {
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (e) {
    throw new LockfileError(`pnpm-lock.yaml is not valid YAML: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!isRecord(doc)) throw new LockfileError('pnpm-lock.yaml has an unexpected shape');
  const importers = doc['importers'];
  const root = isRecord(importers) && isRecord(importers['.']) ? importers['.'] : doc;
  const out = new Map<string, string>();
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const deps = root[group];
    if (!isRecord(deps)) continue;
    for (const [name, entry] of Object.entries(deps)) {
      const raw = isRecord(entry) ? str(entry['version']) : str(entry);
      const version = raw ? cleanPnpmVersion(raw, name) : undefined;
      if (version) out.set(name, version);
    }
  }
  return out;
}

/** Split `name@range` at the last `@` that is not the scope marker. */
function splitDescriptor(descriptor: string): { name: string; range: string } | null {
  const at = descriptor.lastIndexOf('@');
  if (at <= 0) return null;
  return { name: descriptor.slice(0, at), range: descriptor.slice(at + 1).replace(/^npm:/, '') };
}

/** Map `name@range` descriptor → resolved version, for yarn classic and berry lockfiles. */
function yarnVersions(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const add = (keys: string, version: string | undefined): void => {
    if (!version) return;
    for (const raw of keys.split(',')) {
      const d = splitDescriptor(raw.trim().replace(/^"|"$/g, ''));
      if (d) out.set(`${d.name}@${d.range}`, version);
    }
  };
  if (/^__metadata:/m.test(text)) {
    let doc: unknown;
    try {
      doc = parseYaml(text);
    } catch (e) {
      throw new LockfileError(`yarn.lock is not valid YAML: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (isRecord(doc)) {
      for (const [keys, entry] of Object.entries(doc)) {
        if (isRecord(entry)) add(keys, str(entry['version']) ?? (typeof entry['version'] === 'number' ? String(entry['version']) : undefined));
      }
    }
    return out;
  }
  let keys: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    if (!/^\s/.test(line) && line.endsWith(':')) {
      keys = line.slice(0, -1);
      continue;
    }
    const m = /^ {2}version:?\s+"?([^"\s]+)"?\s*$/.exec(line);
    if (m && keys !== null) {
      add(keys, m[1]);
      keys = null;
    }
  }
  return out;
}

/** Resolved versions of the manifest's direct dependencies, as recorded in a lockfile. */
export function directVersions(kind: LockfileKind, lock: string, manifest: Manifest): Map<string, string> {
  const ranges = directRanges(manifest);
  const out = new Map<string, string>();
  if (kind === 'yarn') {
    const byDescriptor = yarnVersions(lock);
    for (const [name, range] of ranges) {
      const version = byDescriptor.get(`${name}@${range.replace(/^npm:/, '')}`);
      if (version) out.set(name, version);
    }
    return out;
  }
  const all = kind === 'npm' ? npmVersions(lock) : pnpmVersions(lock);
  for (const name of ranges.keys()) {
    const version = all.get(name);
    if (version) out.set(name, version);
  }
  return out;
}

export interface LockSide {
  lock: string;
  manifest: Manifest;
}

/**
 * Direct dependencies whose resolved version changed between two revisions of a lockfile.
 * Packages that were added or removed are not bumps and are left out.
 */
export function diffLockfiles(kind: LockfileKind, base: LockSide, head: LockSide): Bump[] {
  const before = directVersions(kind, base.lock, base.manifest);
  const after = directVersions(kind, head.lock, head.manifest);
  const devOnly = (name: string): boolean =>
    !(head.manifest.dependencies && name in head.manifest.dependencies) && !(head.manifest.optionalDependencies && name in head.manifest.optionalDependencies);
  const bumps: Bump[] = [];
  for (const [name, to] of after) {
    const from = before.get(name);
    if (from && from !== to) bumps.push({ name, from, to, dev: devOnly(name) });
  }
  return bumps.sort((a, b) => a.name.localeCompare(b.name));
}
