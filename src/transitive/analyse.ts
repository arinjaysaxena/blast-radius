// Breaking changes in the dependencies of the analysed package that its public types expose to consumers.
import semver from 'semver';
import { DiffCache, diffPackagesCached } from '../diff/index.js';
import { loadPackage } from '../extract/index.js';
import type { LoadedPackage } from '../extract/index.js';
import type { ApiChange, TransitiveImpact } from '../model/types.js';
import { findLeakedDependencies } from './leaks.js';
import type { LeakedDependency } from './leaks.js';

/** The part of the registry resolver this analysis needs. */
export interface DependencyResolver {
  resolve(spec: string): Promise<{ dir: string; version: string | null }>;
}

export interface TransitiveDeps {
  resolver: DependencyResolver;
  diffCache?: DiffCache | undefined;
  /** Receives dependencies that could not be compared and why. */
  warn?: (message: string) => void;
}

/** Key a change by the exported symbol it belongs to, in the notation leaks use: `Name` or `./sub#Name`. */
export function symbolKey(change: string): string {
  const hash = change.indexOf('#');
  const prefix = hash >= 0 ? change.slice(0, hash + 1) : '';
  const name = change.slice(hash + 1);
  return `${prefix}${name.split('.')[0] ?? name}`;
}

/** Whether a change to `change` is visible through the imports in `leaked.symbols`. */
export function isLeaked(change: ApiChange, symbols: ReadonlySet<string>): boolean {
  const key = symbolKey(change.name);
  if (symbols.has(key)) return true;
  const hash = key.indexOf('#');
  return symbols.has(hash >= 0 ? `${key.slice(0, hash + 1)}*` : '*');
}

function mergeLeaks(a: LeakedDependency[], b: LeakedDependency[]): LeakedDependency[] {
  const byName = new Map<string, LeakedDependency>();
  for (const l of [...a, ...b]) {
    const prev = byName.get(l.name);
    byName.set(l.name, prev
      ? { name: l.name, symbols: [...new Set([...prev.symbols, ...l.symbols])].sort(), files: [...new Set([...prev.files, ...l.files])].sort() }
      : l);
  }
  return [...byName.values()].sort((x, y) => x.name.localeCompare(y.name));
}

/**
 * Compare, for every dependency whose declared range changed between the two versions of the package, the versions
 * each range resolves to, and report the breaking changes among the symbols the package's public types import.
 * Dependencies added or removed are not compared: there is no other version to diff against.
 */
export async function analyseTransitive(oldPkg: LoadedPackage, newPkg: LoadedPackage, deps: TransitiveDeps): Promise<TransitiveImpact[]> {
  const warn = deps.warn ?? ((): void => undefined);
  const leaks = mergeLeaks(findLeakedDependencies(oldPkg), findLeakedDependencies(newPkg));
  const out: TransitiveImpact[] = [];
  for (const leak of leaks) {
    const fromRange = oldPkg.dependencies?.[leak.name];
    const toRange = newPkg.dependencies?.[leak.name];
    if (fromRange === undefined || toRange === undefined || fromRange === toRange) continue;
    if (!semver.validRange(fromRange) || !semver.validRange(toRange)) {
      warn(`${leak.name}: cannot compare ranges "${fromRange}" and "${toRange}" (only semver ranges are supported)`);
      continue;
    }
    try {
      const [a, b] = await Promise.all([deps.resolver.resolve(`${leak.name}@${fromRange}`), deps.resolver.resolve(`${leak.name}@${toRange}`)]);
      if (a.version !== null && a.version === b.version) continue;
      const changes = diffPackagesCached(loadPackage(a.dir), loadPackage(b.dir), deps.diffCache).changes;
      const symbols = new Set(leak.symbols);
      const breaking = changes.filter((c) => c.breaking && isLeaked(c, symbols));
      if (!breaking.length) continue;
      out.push({
        dependency: leak.name,
        fromRange,
        toRange,
        from: a.version ?? fromRange,
        to: b.version ?? toRange,
        via: leak.files,
        symbols: leak.symbols,
        breaking,
      });
    } catch (e) {
      warn(`${leak.name}: could not compare ${fromRange} with ${toRange}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}
