// Content-addressed cache of package diffs. Type-checking two package versions against each other is the most
// expensive step of an analysis and is a pure function of the two declaration trees, so its result is stored under a
// hash of those trees and reused by later runs (the Action re-analyses the same bump on every push to a PR).
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import type { LoadedPackage } from '../extract/index.js';
import type { ApiChange } from '../model/types.js';
import { diffPackages } from './checker.js';

/** Bump when the compatibility rules or the shape of `ApiChange` change, so older entries are never reused. */
export const ENGINE_VERSION = 1;

interface Envelope {
  engine: number;
  typescript: string;
  key: string;
  changes: ApiChange[];
}

const sha = (data: string): string => createHash('sha256').update(data).digest('hex');

/** Hash of everything the diff can observe about a package: manifest identity, entries and every source file. */
export function fingerprintPackage(pkg: LoadedPackage): string {
  const h = createHash('sha256');
  h.update(JSON.stringify([pkg.name, pkg.version, pkg.entries.map((e) => [e.subpath, e.file])]));
  for (const path of Object.keys(pkg.files).sort()) {
    h.update('\0').update(path).update('\0').update(sha(pkg.files[path] ?? ''));
  }
  return h.digest('hex');
}

function isChange(v: unknown): v is ApiChange {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as Record<string, unknown>;
  return typeof c['name'] === 'string' && typeof c['change'] === 'string' && typeof c['breaking'] === 'boolean' && Array.isArray(c['reasons']);
}

export class DiffCache {
  constructor(readonly root: string) {}

  private file(key: string): string {
    return join(this.root, 'diffs', `${key}.json`);
  }

  /** Cache key for diffing `oldPkg` against `newPkg` with this engine and TypeScript version. */
  key(oldPkg: LoadedPackage, newPkg: LoadedPackage): string {
    return sha(JSON.stringify([ENGINE_VERSION, ts.version, fingerprintPackage(oldPkg), fingerprintPackage(newPkg)]));
  }

  /** A stored result, or undefined for a miss. Corrupt or foreign entries count as misses. */
  get(key: string): ApiChange[] | undefined {
    try {
      const env = JSON.parse(readFileSync(this.file(key), 'utf8')) as Partial<Envelope>;
      if (env.engine !== ENGINE_VERSION || env.typescript !== ts.version || env.key !== key) return undefined;
      if (!Array.isArray(env.changes) || !env.changes.every(isChange)) return undefined;
      return env.changes;
    } catch {
      return undefined;
    }
  }

  /** Store a result atomically. Best effort: a read-only or full disk must never fail an analysis. */
  set(key: string, changes: ApiChange[]): void {
    const target = this.file(key);
    const tmp = `${target}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
    try {
      mkdirSync(join(this.root, 'diffs'), { recursive: true });
      const env: Envelope = { engine: ENGINE_VERSION, typescript: ts.version, key, changes };
      writeFileSync(tmp, JSON.stringify(env));
      renameSync(tmp, target);
    } catch {
      try {
        rmSync(tmp, { force: true });
      } catch {
        // nothing useful to do: the cache is best effort
      }
    }
  }

  /** Number of stored diffs. */
  size(): number {
    try {
      return readdirSync(join(this.root, 'diffs')).filter((f) => f.endsWith('.json')).length;
    } catch {
      return 0;
    }
  }

  /** Delete every stored diff and return how many there were. */
  clear(): number {
    const n = this.size();
    rmSync(join(this.root, 'diffs'), { recursive: true, force: true });
    return n;
  }
}

export interface CachedDiff {
  changes: ApiChange[];
  /** Whether the result came from the cache. */
  hit: boolean;
}

/** `diffPackages`, reading from and writing to `cache` when one is given. */
export function diffPackagesCached(oldPkg: LoadedPackage, newPkg: LoadedPackage, cache?: DiffCache): CachedDiff {
  if (!cache) return { changes: diffPackages(oldPkg, newPkg), hit: false };
  const key = cache.key(oldPkg, newPkg);
  const stored = cache.get(key);
  if (stored) return { changes: stored, hit: true };
  const changes = diffPackages(oldPkg, newPkg);
  cache.set(key, changes);
  return { changes, hit: false };
}
