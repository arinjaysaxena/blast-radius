// Which dependencies of a package show up in its public declaration files. A dependency whose types appear there
// "leaks": users of the package see its types, so a breaking change in the dependency can break their code even when
// the package itself did not change its own API.
import { builtinModules } from 'node:module';
import ts from 'typescript';
import type { LoadedPackage } from '../extract/index.js';

/** A runtime dependency whose declarations the package's public types import. */
export interface LeakedDependency {
  name: string;
  /**
   * Imported symbols as the diff names them: `Name` for the dependency's root module, `./sub#Name` for a subpath
   * export. `*` (or `./sub#*`) stands for a namespace or star import, which exposes every export of that module.
   */
  symbols: string[];
  /** Declaration files of the package (relative paths) that import the dependency, sorted. */
  files: string[];
}

const BUILTINS = new Set(builtinModules);

/** Split a module specifier into package name and subpath (`.` for the root); undefined for relative and builtin ones. */
export function splitSpecifier(spec: string): { name: string; subpath: string } | undefined {
  if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:')) return undefined;
  const parts = spec.split('/');
  const nameLen = spec.startsWith('@') ? 2 : 1;
  const name = parts.slice(0, nameLen).join('/');
  if (!name || (nameLen === 2 && parts.length < 2) || BUILTINS.has(name)) return undefined;
  const rest = parts.slice(nameLen).join('/');
  return { name, subpath: rest ? `./${rest}` : '.' };
}

interface Reference {
  spec: string;
  /** Imported names; `*` for namespace, star and bare `import()` references. */
  names: string[];
}

const stringOf = (n: ts.Node | undefined): string | undefined => (n && ts.isStringLiteralLike(n) ? n.text : undefined);

/** Every module reference in one declaration file that can appear in a type position. */
function referencesIn(file: string, text: string): Reference[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: Reference[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const spec = stringOf(node.moduleSpecifier);
      const clause = node.importClause;
      if (spec && clause) {
        const names: string[] = [];
        if (clause.name) names.push('default');
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) names.push('*');
        else if (bindings) for (const el of bindings.elements) names.push((el.propertyName ?? el.name).text);
        out.push({ spec, names });
      }
    } else if (ts.isExportDeclaration(node)) {
      const spec = stringOf(node.moduleSpecifier);
      if (spec) {
        const clause = node.exportClause;
        out.push({ spec, names: clause && ts.isNamedExports(clause) ? clause.elements.map((el) => (el.propertyName ?? el.name).text) : ['*'] });
      }
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const spec = stringOf(node.moduleReference.expression);
      if (spec) out.push({ spec, names: ['*'] });
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const spec = stringOf(node.argument.literal);
      if (spec) {
        const q = node.qualifier;
        const first = q ? (ts.isIdentifier(q) ? q : leftmost(q)) : undefined;
        out.push({ spec, names: [first ? first.text : '*'] });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function leftmost(q: ts.EntityName): ts.Identifier {
  let cur = q;
  while (ts.isQualifiedName(cur)) cur = cur.left;
  return cur;
}

/** Resolve a relative specifier from `from` to a declaration file in `files`, or undefined. */
function resolveRelative(files: Record<string, string>, from: string, spec: string): string | undefined {
  const dir = from.slice(0, from.lastIndexOf('/') + 1);
  const stack: string[] = [];
  for (const part of `${dir}${spec}`.split('/')) {
    if (part === '..') stack.pop();
    else if (part !== '.' && part !== '') stack.push(part);
  }
  const base = `/${stack.join('/')}`;
  const stem = base.replace(/\.(?:[mc]?js|[mc]?ts|jsx|tsx)$/, '');
  const stems = stem === base ? [base] : [stem, base];
  for (const s of stems) {
    for (const cand of [`${s}.d.ts`, `${s}.d.mts`, `${s}.d.cts`, `${s}.ts`, `${s}/index.d.ts`, s]) if (cand in files) return cand;
  }
  return undefined;
}

/**
 * The dependencies of `pkg` that its public declarations import. Only files reachable from the package's entry
 * declarations are read, and only dependencies the package declares (`dependencies`, `peerDependencies`,
 * `optionalDependencies`) count: types of a devDependency are never installed for consumers.
 */
export function findLeakedDependencies(pkg: LoadedPackage): LeakedDependency[] {
  const declared = pkg.dependencies ?? {};
  const symbols = new Map<string, Set<string>>();
  const files = new Map<string, Set<string>>();
  const seen = new Set<string>();
  const queue = pkg.entries.map((e) => `/${e.file}`);
  while (queue.length) {
    const file = queue.shift();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    const text = pkg.files[file];
    if (text === undefined) continue;
    for (const ref of referencesIn(file, text)) {
      if (ref.spec.startsWith('.')) {
        const next = resolveRelative(pkg.files, file, ref.spec);
        if (next) queue.push(next);
        continue;
      }
      const split = splitSpecifier(ref.spec);
      if (!split || split.name === pkg.name || !(split.name in declared)) continue;
      const set = symbols.get(split.name) ?? new Set<string>();
      for (const n of ref.names) set.add(split.subpath === '.' ? n : `${split.subpath}#${n}`);
      symbols.set(split.name, set);
      const fileSet = files.get(split.name) ?? new Set<string>();
      fileSet.add(file.slice(1));
      files.set(split.name, fileSet);
    }
  }
  return [...symbols.keys()].sort().map((name) => ({
    name,
    symbols: [...(symbols.get(name) ?? [])].sort(),
    files: [...(files.get(name) ?? [])].sort(),
  }));
}
