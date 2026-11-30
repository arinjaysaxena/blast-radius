// Extract the public API (exported symbols + signatures) from TypeScript sources.
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import ts from 'typescript';
import type { ApiKind, ApiMap } from '../model/types.js';
import { describeSymbol } from './details.js';

const ENTRY = '/__entry__.ts';

export const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ['lib.es2022.d.ts'],
  noResolve: true,
  skipLibCheck: true,
  strict: true,
};

export function kindOf(symbol: ts.Symbol): ApiKind {
  const f = symbol.flags;
  if (f & ts.SymbolFlags.Class) return 'class';
  if (f & ts.SymbolFlags.Function) return 'function';
  if (f & ts.SymbolFlags.Interface) return 'interface';
  if (f & ts.SymbolFlags.Enum) return 'enum';
  if (f & ts.SymbolFlags.TypeAlias) return 'type';
  if (f & (ts.SymbolFlags.Variable | ts.SymbolFlags.Property)) return 'variable';
  if (f & ts.SymbolFlags.Module) return 'namespace';
  return 'unknown';
}

function signatureOf(checker: ts.TypeChecker, symbol: ts.Symbol, node: ts.Node): string {
  const resolved = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const decl: ts.Node = resolved.declarations?.[0] ?? node;
  const flags: ts.TypeFormatFlags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;
  const type = checker.getTypeOfSymbolAtLocation(resolved, decl);
  const kind = kindOf(resolved);
  if (kind === 'function') {
    return type
      .getCallSignatures()
      .map((s) => checker.signatureToString(s, decl, flags))
      .join(' | ');
  }
  if (kind === 'type' && ts.isTypeAliasDeclaration(decl)) return decl.type.getText().replace(/\s+/g, ' ');
  if (kind === 'enum') {
    const members = [...(resolved.exports?.values() ?? [])]
      .map((m) => `${m.name}=${m.valueDeclaration && ts.isEnumMember(m.valueDeclaration) ? JSON.stringify(checker.getConstantValue(m.valueDeclaration)) : ''}`)
      .sort();
    return `enum { ${members.join('; ')} }`;
  }
  if (kind === 'namespace') {
    const members = checker
      .getExportsOfModule(resolved)
      .map((m) => `${m.name}: ${kindOf(m)}`)
      .sort();
    return `namespace { ${members.join('; ')} }`;
  }
  if (kind === 'class' || kind === 'interface' || kind === 'type') {
    const declared = checker.getDeclaredTypeOfSymbol(resolved);
    const fmt = (p: ts.Symbol, prefix = ''): string =>
      `${prefix}${p.name}${p.flags & ts.SymbolFlags.Optional ? '?' : ''}: ${checker.typeToString(checker.getTypeOfSymbolAtLocation(p, decl), decl, flags)}`;
    const isPrivate = (p: ts.Symbol): boolean => {
      const d = p.valueDeclaration;
      if (!d) return false;
      if ((ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Private) !== 0) return true;
      const name = (d as ts.NamedDeclaration).name;
      return name !== undefined && ts.isPrivateIdentifier(name);
    };
    const members = checker.getPropertiesOfType(declared).filter((p) => !isPrivate(p)).map((p) => fmt(p));
    const statics = kind === 'class' ? type.getProperties().filter((p) => p.name !== 'prototype' && !isPrivate(p)).map((p) => fmt(p, 'static ')) : [];
    members.push(...statics);
    members.sort();
    const ctor = kind === 'class' ? type.getConstructSignatures().map((s) => `new ${checker.signatureToString(s, decl, flags)}`) : [];
    if (kind === 'type' && !members.length) return checker.typeToString(declared, decl, flags);
    return [...ctor, `{ ${members.join('; ')} }`].join(' ');
  }
  return checker.typeToString(type, decl, flags);
}

/**
 * Packages such as date-fns 2 describe themselves with a script-style `typings.d.ts` holding
 * `declare module 'pkg' { ... }` blocks instead of a file that is a module. The checker merges every block of the
 * same name into one symbol, so any one declaration name leads to the whole module.
 */
export function ambientModuleSymbol(checker: ts.TypeChecker, sf: ts.SourceFile, packageName: string | null): ts.Symbol | undefined {
  if (!packageName) return undefined;
  for (const stmt of sf.statements) {
    if (ts.isModuleDeclaration(stmt) && ts.isStringLiteral(stmt.name) && stmt.name.text === packageName) return checker.getSymbolAtLocation(stmt.name);
  }
  return undefined;
}

function apiFromProgram(program: ts.Program, entry: string, packageName: string | null): ApiMap {
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(entry);
  const moduleSymbol = sf && (checker.getSymbolAtLocation(sf) ?? ambientModuleSymbol(checker, sf, packageName));
  const api: ApiMap = {};
  if (!moduleSymbol) return api;
  for (const sym of checker.getExportsOfModule(moduleSymbol).sort((a, b) => a.name.localeCompare(b.name))) {
    const target = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
    api[sym.name] = { kind: kindOf(target), signature: signatureOf(checker, sym, sf), ...describeSymbol(checker, target, sym, sf, packageName) };
  }
  // `export = x` makes the module itself the value; surface it so its call signature is not lost.
  const equals = moduleSymbol.exports?.get(ts.InternalSymbolName.ExportEquals);
  if (equals) {
    const target = equals.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(equals) : equals;
    api['export='] = { kind: kindOf(target), signature: signatureOf(checker, equals, sf), ...describeSymbol(checker, target, equals, sf, packageName) };
  }
  return api;
}

const LIB_DEFAULT = ts.getDefaultLibFilePath(OPTIONS);
const LIB_DIR = dirname(LIB_DEFAULT);
const libCache = new Map<string, ts.SourceFile>();

/** Standard library declarations (Array, Promise, Map...) come from the installed compiler; everything else is in memory. */
function libFile(name: string, lang: ts.ScriptTarget | ts.CreateSourceFileOptions): ts.SourceFile | undefined {
  if (!name.startsWith(LIB_DIR) || !/\.d\.ts$/.test(name)) return undefined;
  const hit = libCache.get(name);
  if (hit) return hit;
  try {
    const sf = ts.createSourceFile(name, readFileSync(name, 'utf8'), lang);
    libCache.set(name, sf);
    return sf;
  } catch {
    return undefined;
  }
}

export function memoryProgram(all: Record<string, string>, options: ts.CompilerOptions): ts.CompilerHost {
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name, lang) => {
    const text = all[name];
    return text === undefined ? libFile(name, lang) : ts.createSourceFile(name, text, lang, true);
  };
  host.fileExists = (name) => name in all || libFile(name, ts.ScriptTarget.ES2022) !== undefined;
  host.readFile = (name) => all[name];
  // Every ancestor directory of every file, computed once: the resolver asks about directories constantly.
  const dirs = new Set<string>(['/']);
  for (const f of Object.keys(all)) for (let d = dirname(f); !dirs.has(d); d = dirname(d)) dirs.add(d);
  host.directoryExists = (dir) => dirs.has(dir.length > 1 && dir.endsWith('/') ? dir.slice(0, -1) : dir);
  host.getDefaultLibFileName = () => LIB_DEFAULT;
  return host;
}

/**
 * Extract exports from TS source text. `files` may add extra modules ({ '/other.ts': '...' })
 * that the entry can import from. Returns { name: { kind, signature } } sorted by name.
 */
export function extractApi(source: string, files: Record<string, string> = {}, packageName: string | null = null): ApiMap {
  const all = { ...files, [ENTRY]: source };
  const host = memoryProgram(all, OPTIONS);
  return apiFromProgram(ts.createProgram({ rootNames: Object.keys(all), options: OPTIONS, host }), ENTRY, packageName);
}

/** Extract the API from in-memory files ({ '/index.d.ts': '...' }) starting at `entry`, resolving relative imports. */
export function extractApiFromFiles(files: Record<string, string>, entry: string, packageName: string | null = null): ApiMap {
  const options = { ...OPTIONS, noResolve: false };
  const host = memoryProgram(files, options);
  return apiFromProgram(ts.createProgram({ rootNames: [entry], options, host }), entry, packageName);
}

/**
 * Extract the API of several entry modules of one package from a single program, so declaration files shared by
 * the entries (a package with hundreds of subpath exports) are parsed and bound once. Result order follows `entries`.
 */
export function extractApisFromFiles(files: Record<string, string>, entries: readonly string[], packageName: string | null = null): ApiMap[] {
  const options = { ...OPTIONS, noResolve: false };
  const host = memoryProgram(files, options);
  const program = ts.createProgram({ rootNames: [...entries], options, host });
  return entries.map((entry) => apiFromProgram(program, entry, packageName));
}
