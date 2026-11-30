// Attribute call sites to API changes.
import type { ApiChange, CallSite } from '../model/types.js';

export interface MappedChanges {
  impacted: { entry: ApiChange; sites: CallSite[] }[];
  untouched: ApiChange[];
  totalSites: number;
}

/**
 * Does a change to API entry `name` affect this site? Entries are named by export (`make`), by member
 * (`Schema.errors`) or, for subpath modules, with a `./sub#` prefix. A checker-resolved site matches by its member
 * path; a syntactic site (no usage kind) knows only the export, so it matches every change below that export.
 */
export function changeAffectsSite(name: string, site: Pick<CallSite, 'symbol' | 'path' | 'usage'>): boolean {
  const n = name.includes('#') ? name.slice(name.indexOf('#') + 1) : name;
  if (site.symbol === n) return true;
  // Checker-resolved sites omit `path` when it equals `symbol`; only the syntactic scanner lacks a usage kind.
  if (site.usage === undefined) return site.path === undefined ? n.startsWith(`${site.symbol}.`) : site.path === n || site.path.startsWith(`${n}.`);
  const path = site.path ?? site.symbol;
  return path === n || path.startsWith(`${n}.`);
}

/**
 * Map diff entries onto call sites. Additions are ignored. Bare namespace uses ("*", e.g. passing
 * the whole module around) are not attributed to any symbol.
 */
export function mapChangesToSites(entries: ApiChange[], sites: CallSite[]): MappedChanges {
  const impacted: MappedChanges['impacted'] = [];
  const untouched: ApiChange[] = [];
  for (const entry of entries.filter((e) => e.change !== 'added')) {
    const exact = sites.filter((s) => changeAffectsSite(entry.name, s));
    if (exact.length) impacted.push({ entry, sites: exact });
    else untouched.push(entry);
  }
  const unique = new Set(impacted.flatMap((i) => i.sites.map((s) => `${s.file}:${s.line}:${s.column}`)));
  return { impacted, untouched, totalSites: unique.size };
}
