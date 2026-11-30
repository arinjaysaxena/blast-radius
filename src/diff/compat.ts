// Cross-version type comparison. Both versions of a package are loaded into ONE
// ts.Program under synthetic roots so the checker can relate their types.
import ts from 'typescript';
import { OPTIONS, ambientModuleSymbol, memoryProgram } from '../extract/api.js';
import type { LoadedPackage } from '../extract/package.js';

export const OLD_ROOT = '/__old__/node_modules';
export const NEW_ROOT = '/__new__/node_modules';

export type Side = 'old' | 'new';

/** `isTypeAssignableTo` is public since TypeScript 5.4 but was internal before; keep one seam so a change shows up in one place. */
interface AssignabilityChecker {
  isTypeAssignableTo?: (source: ts.Type, target: ts.Type) => boolean;
}

/** True when this TypeScript exposes the checker's assignability relation (the guard test asserts it). */
export function hasAssignability(checker: ts.TypeChecker): boolean {
  return typeof (checker as unknown as AssignabilityChecker).isTypeAssignableTo === 'function';
}

/** One program holding the old and the new declaration trees of a package. */
export class VersionPair {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  private readonly roots: Record<Side, string>;
  /** Names of the ambient modules (`declare module 'x'`) each side's files declare. */
  private readonly ambient: Record<Side, Set<string>> = { old: new Set(), new: new Set() };

  constructor(
    readonly oldPkg: LoadedPackage,
    readonly newPkg: LoadedPackage,
  ) {
    const name = oldPkg.name ?? newPkg.name ?? 'pkg';
    this.roots = { old: `${OLD_ROOT}/${name}`, new: `${NEW_ROOT}/${name}` };
    const all: Record<string, string> = {};
    for (const side of ['old', 'new'] as const) {
      const pkg = side === 'old' ? oldPkg : newPkg;
      const names = ambientNames(Object.values(pkg.files));
      this.ambient[side] = names;
      const rewrite = ambientRewriter(side, names);
      for (const [path, text] of Object.entries(pkg.files)) all[this.roots[side] + path] = rewrite(text);
    }
    const options: ts.CompilerOptions = { ...OPTIONS, noResolve: false };
    const rootNames = [...oldPkg.entries.map((e) => this.path('old', e.file)), ...newPkg.entries.map((e) => this.path('new', e.file))];
    this.program = ts.createProgram({ rootNames, options, host: memoryProgram(all, options) });
    this.checker = this.program.getTypeChecker();
  }

  /** Synthetic path of a package-relative file on one side. */
  path(side: Side, file: string): string {
    return `${this.roots[side]}/${file.replace(/^\//, '')}`;
  }

  /** Exports of one entry module, aliases resolved, keyed by export name. */
  exportsOf(side: Side, file: string): Map<string, ts.Symbol> {
    const out = new Map<string, ts.Symbol>();
    const sf = this.program.getSourceFile(this.path(side, file));
    const name = this.oldPkg.name ?? this.newPkg.name;
    const mod = sf && (this.checker.getSymbolAtLocation(sf) ?? ambientModuleSymbol(this.checker, sf, name ? ambientName(side, name) : null));
    return mod ? this.exportsOfModule(mod) : out;
  }

  /**
   * Ambient modules declared by one side's script-style files (`declare module 'fs'` in `@types/node`), other than
   * the package's own name, keyed by their real module name.
   */
  ambientModules(side: Side): Map<string, Map<string, ts.Symbol>> {
    const out = new Map<string, Map<string, ts.Symbol>>();
    const own = this.oldPkg.name ?? this.newPkg.name;
    for (const sf of this.program.getSourceFiles()) {
      if (!sf.fileName.startsWith(`${this.roots[side]}/`) || ts.isExternalModule(sf)) continue;
      for (const stmt of sf.statements) {
        if (!ts.isModuleDeclaration(stmt) || !ts.isStringLiteral(stmt.name)) continue;
        const real = stmt.name.text.slice(ambientName(side, '').length);
        const sym = this.checker.getSymbolAtLocation(stmt.name);
        if (real === own || !stmt.name.text.startsWith(ambientName(side, '')) || !sym || out.has(real)) continue;
        out.set(real, this.exportsOfModule(sym));
      }
    }
    return out;
  }

  private exportsOfModule(mod: ts.Symbol): Map<string, ts.Symbol> {
    const out = new Map<string, ts.Symbol>();
    for (const s of this.checker.getExportsOfModule(mod)) {
      out.set(s.name, s.flags & ts.SymbolFlags.Alias ? this.checker.getAliasedSymbol(s) : s);
    }
    const eq = mod.exports?.get(ts.InternalSymbolName.ExportEquals);
    if (eq) out.set('export=', eq.flags & ts.SymbolFlags.Alias ? this.checker.getAliasedSymbol(eq) : eq);
    return out;
  }

  /** Is a value of type `from` usable where `to` is expected? Falls back to textual equality when the relation is unavailable. */
  assignable(from: ts.Type, to: ts.Type): boolean {
    if (from === to) return true;
    const rel = (this.checker as unknown as AssignabilityChecker).isTypeAssignableTo;
    if (typeof rel === 'function') return rel.call(this.checker, from, to);
    return this.text(from) === this.text(to);
  }

  text(type: ts.Type): string {
    return this.checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope);
  }
}

/** Name under which a side's ambient module is filed, so the two versions never merge into one declaration. */
export function ambientName(side: Side, name: string): string {
  return `${side === 'old' ? '__old__' : '__new__'}:${name}`;
}

const AMBIENT_DECL = /\bdeclare\s+module\s+(['"])([^'"\n]+)\1/g;

/** Every `declare module 'x'` name found in the given sources. */
export function ambientNames(sources: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const text of sources) {
    if (!text.includes('declare module')) continue;
    for (const m of text.matchAll(AMBIENT_DECL)) names.add(m[2] as string);
  }
  return names;
}

/**
 * Rewriter that files `declare module 'x'` blocks, and the import specifiers that point at them, under a side's
 * private names. Without it both versions' blocks for `fs` (or the package itself) would merge into one module.
 */
export function ambientRewriter(side: Side, names: ReadonlySet<string>): (text: string) => string {
  if (!names.size) return (text) => text;
  const alt = [...names].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const re = new RegExp(`(\\bdeclare\\s+module\\s+|\\bfrom\\s+|\\bimport\\s*\\(\\s*|\\bimport\\s+|\\brequire\\s*\\(\\s*)(['"])(${alt})\\2`, 'g');
  return (text) => text.replace(re, (_m, pre: string, q: string, n: string) => `${pre}${q}${ambientName(side, n)}${q}`);
}
