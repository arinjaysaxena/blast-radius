// Checker-based usage resolution: maps every use in a user project back to the package symbol it refers to.
import ts from 'typescript';
import type { CallSite, UsageKind } from '../model/types.js';
import { createPrograms, relPosix } from './project.js';
import type { HostSource, LoadedProject } from './project.js';
import { MAX_FILE_BYTES, matchesPackage } from './scan.js';
import { statSync } from 'node:fs';

export interface ResolveOptions {
  /** Extra absolute directories whose files count as the package (symlinked workspaces, `file:` specs). */
  packageDirs?: string[];
  /** Longest argument text kept per argument. */
  maxArgChars?: number;
  /** Files larger than this (bundles, generated code) are left out of the programs entirely. */
  maxBytes?: number;
  /** Called with the project-relative path of every skipped file. */
  onSkip?: (relPath: string) => void;
  /** Compiler host override, e.g. one that resolves the package to a cached version. */
  host?: HostSource;
}

const posix = (p: string): string => p.replace(/\\/g, '/');
const DECLARATION_FILE = /\.d\.[cm]?ts$/;

/** `@scope/name` → `scope__name`, the directory name DefinitelyTyped uses. */
const typesDirName = (pkg: string): string => (pkg.startsWith('@') ? pkg.slice(1).replace('/', '__') : pkg);

/** Predicate: does this file belong to package `pkg` (installed, `@types`, or an extra directory)? */
export function packageFileMatcher(pkg: string, extraDirs: string[] = []): (file: string) => boolean {
  const dirs = extraDirs.map((d) => `${posix(d).replace(/\/+$/, '')}/`);
  const marker = `/node_modules/${pkg}/`;
  const typesMarker = `/node_modules/@types/${typesDirName(pkg)}/`;
  return (file) => {
    const f = posix(file);
    return f.includes(marker) || f.includes(typesMarker) || dirs.some((d) => f.startsWith(d));
  };
}

interface Target {
  /** Export name of the top-level symbol (`default` for default exports). */
  symbol: string;
  /** Dotted path from the export down to the used member; equals `symbol` for the export itself. */
  path: string;
  module?: string;
}

const nameOf = (node: ts.Node): string | undefined => {
  const n = (node as { name?: ts.Node }).name;
  if (!n) return undefined;
  if (ts.isIdentifier(n) || ts.isStringLiteralLike(n) || ts.isPrivateIdentifier(n)) return n.text;
  return undefined;
};

const NAMED_CONTAINERS = (n: ts.Node): boolean =>
  ts.isClassDeclaration(n) || ts.isInterfaceDeclaration(n) || ts.isModuleDeclaration(n) || ts.isEnumDeclaration(n) ||
  ts.isTypeAliasDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n) || ts.isMethodSignature(n) ||
  ts.isPropertySignature(n) || ts.isMethodDeclaration(n) || ts.isPropertyDeclaration(n) || ts.isGetAccessor(n) ||
  ts.isSetAccessor(n) || ts.isEnumMember(n) || ts.isClassExpression(n);

/** Names from the outermost named declaration down to `decl`, skipping anonymous containers (type literals, blocks). */
function declarationPath(decl: ts.Declaration): string[] {
  const names: string[] = [];
  for (let n: ts.Node = decl; !ts.isSourceFile(n); n = n.parent) {
    if (!NAMED_CONTAINERS(n)) continue;
    const name = nameOf(n);
    if (name !== undefined) names.unshift(name);
  }
  return names;
}

const truncate = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

class FileResolver {
  private readonly checker: ts.TypeChecker;
  /** Declaration → export name, per package entry module reached through an import. */
  private readonly exportNames = new Map<ts.Node, { name: string; module: string }>();
  private readonly seenModules = new Set<ts.Symbol>();
  private readonly localTargets = new Map<ts.Symbol, ts.Symbol>();
  readonly sites: CallSite[] = [];

  constructor(
    private readonly program: ts.Program,
    private readonly sf: ts.SourceFile,
    private readonly rel: string,
    private readonly pkg: string,
    private readonly inPackage: (file: string) => boolean,
    private readonly maxArg: number,
  ) {
    this.checker = program.getTypeChecker();
  }

  run(): void {
    this.collect(this.sf);
    this.walk(this.sf);
  }

  private aliased(sym: ts.Symbol | undefined): ts.Symbol | undefined {
    if (!sym) return undefined;
    if (!(sym.flags & ts.SymbolFlags.Alias)) return sym;
    try {
      return this.checker.getAliasedSymbol(sym);
    } catch {
      return undefined;
    }
  }

  private packageDecl(sym: ts.Symbol | undefined): ts.Declaration | undefined {
    return sym?.declarations?.find((d) => this.inPackage(d.getSourceFile().fileName));
  }

  /** Register the export names of the package module `spec` refers to. */
  private registerModule(spec: ts.Expression): void {
    if (!ts.isStringLiteralLike(spec) || !matchesPackage(spec.text, this.pkg)) return;
    let mod: ts.Symbol | undefined;
    try {
      mod = this.checker.getSymbolAtLocation(spec);
    } catch {
      return;
    }
    if (!mod || this.seenModules.has(mod)) return;
    this.seenModules.add(mod);
    for (const exp of this.checker.getExportsOfModule(mod)) {
      const target = this.aliased(exp);
      for (const d of target?.declarations ?? []) {
        if (!this.exportNames.has(d)) this.exportNames.set(d, { name: exp.name, module: spec.text });
      }
    }
  }

  /** Pass 1: package modules named by import syntax, and locals destructured from them. */
  private collect(node: ts.Node): void {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) this.registerModule(node.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) this.registerModule(node.moduleReference.expression);
    else if (ts.isCallExpression(node) && node.arguments[0] && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      this.registerModule(node.arguments[0]);
    } else if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
      this.collectBindings(node.name, node.initializer);
    }
    ts.forEachChild(node, (c) => { this.collect(c); });
  }

  private collectBindings(pattern: ts.ObjectBindingPattern, init: ts.Expression): void {
    const type = this.checker.getTypeAtLocation(ts.isAwaitExpression(init) ? init.expression : init);
    const source = ts.isAwaitExpression(init) ? this.checker.getAwaitedType(type) ?? type : type;
    for (const el of pattern.elements) {
      if (!ts.isIdentifier(el.name) || el.dotDotDotToken) continue;
      const key = el.propertyName ?? el.name;
      if (!ts.isIdentifier(key)) continue;
      const prop = this.aliased(source.getProperty(key.text));
      const local = this.checker.getSymbolAtLocation(el.name);
      if (prop && local && this.packageDecl(prop)) this.localTargets.set(local, prop);
    }
  }

  private targetOf(sym: ts.Symbol, exportedAs?: string): Target | undefined {
    const decl = this.packageDecl(sym);
    if (!decl) return undefined;
    const names = declarationPath(decl);
    const top = [...(sym.declarations ?? [])].find((d) => this.exportNames.has(d)) ?? decl;
    const rootDecl = this.rootDeclaration(top);
    const known = this.exportNames.get(rootDecl) ?? this.exportNames.get(top);
    const symbol = exportedAs ?? known?.name ?? names[0];
    if (symbol === undefined) return undefined;
    const rest = names.slice(1);
    const target: Target = { symbol, path: [symbol, ...rest].join('.') };
    if (known) target.module = known.module;
    return target;
  }

  /** The outermost named declaration containing `decl`. */
  private rootDeclaration(decl: ts.Node): ts.Node {
    let root = decl;
    for (let n: ts.Node = decl; !ts.isSourceFile(n); n = n.parent) {
      if (NAMED_CONTAINERS(n) && nameOf(n) !== undefined) root = n;
    }
    return root;
  }

  private push(node: ts.Node, t: Target, usage: UsageKind, args?: readonly ts.Expression[]): void {
    const start = node.getStart(this.sf);
    const { line, character } = this.sf.getLineAndCharacterOfPosition(start);
    const text = (this.sf.text.split('\n')[line] ?? '').trim();
    const site: CallSite = {
      file: this.rel, line: line + 1, column: character + 1, symbol: t.symbol, kind: usage === 'import' ? 'import' : 'use', text,
      usage,
    };
    if (t.path !== t.symbol) site.path = t.path;
    if (t.module) site.module = t.module;
    if (args) site.args = args.map((a) => truncate(a.getText(this.sf), this.maxArg));
    this.sites.push(site);
  }

  private importSpecifierSite(node: ts.ImportSpecifier | ts.ExportSpecifier): void {
    const clause = ts.isImportSpecifier(node) ? node.parent.parent.parent : node.parent.parent;
    if (!clause.moduleSpecifier) return;
    const sym = this.aliased(this.checker.getSymbolAtLocation(node.name));
    if (!this.packageDecl(sym) || !sym) return;
    const exported = (node.propertyName ?? node.name).text;
    const t = this.targetOf(sym, exported);
    if (t) this.push(node, t, 'import');
  }

  private classify(id: ts.Identifier): { anchor: ts.Node; usage: UsageKind; args?: readonly ts.Expression[] } {
    const parent = id.parent;
    let expr: ts.Node = id;
    if (ts.isPropertyAccessExpression(parent) && parent.name === id) expr = parent;
    else if (ts.isQualifiedName(parent) && parent.right === id) expr = parent;
    const up = expr.parent;
    if (ts.isCallExpression(up) && up.expression === expr) return { anchor: id, usage: 'call', args: up.arguments };
    if (ts.isNewExpression(up) && up.expression === expr) return { anchor: id, usage: 'construct', args: up.arguments ?? [] };
    if (ts.isTypeReferenceNode(up) && up.typeName === expr) return { anchor: id, usage: 'type' };
    if (ts.isExpressionWithTypeArguments(up) && up.expression === expr && ts.isHeritageClause(up.parent)) {
      return { anchor: id, usage: up.parent.token === ts.SyntaxKind.ImplementsKeyword ? 'implements' : 'extends' };
    }
    if (ts.isTypeQueryNode(up) || ts.isImportTypeNode(up)) return { anchor: id, usage: 'type' };
    return { anchor: id, usage: 'reference' };
  }

  private symbolFor(id: ts.Identifier): ts.Symbol | undefined {
    const parent = id.parent;
    if (ts.isShorthandPropertyAssignment(parent) && parent.name === id) return this.checker.getShorthandAssignmentValueSymbol(parent);
    return this.checker.getSymbolAtLocation(id);
  }

  /** The export name a local import binding was imported as (`Cache` in `import { Cache as C }`). */
  private importedName(local: ts.Symbol): string | undefined {
    if (!(local.flags & ts.SymbolFlags.Alias)) return undefined;
    const d = local.declarations?.[0];
    if (d && ts.isImportSpecifier(d)) return (d.propertyName ?? d.name).text;
    if (d && ts.isImportClause(d)) return 'default';
    return undefined;
  }

  private walk(node: ts.Node): void {
    if (ts.isImportSpecifier(node) || (ts.isExportSpecifier(node) && node.parent.parent.moduleSpecifier)) {
      this.importSpecifierSite(node);
      return;
    }
    if (ts.isImportClause(node) && node.name) {
      const sym = this.aliased(this.checker.getSymbolAtLocation(node.name));
      const t = sym && this.packageDecl(sym) ? this.targetOf(sym, 'default') : undefined;
      if (t) this.push(node.name, t, 'import');
      if (node.namedBindings) this.walk(node.namedBindings);
      return;
    }
    if (ts.isNamespaceImport(node) || ts.isImportEqualsDeclaration(node)) return;
    if (ts.isIdentifier(node)) this.identifier(node);
    ts.forEachChild(node, (c) => { this.walk(c); });
  }

  private identifier(id: ts.Identifier): void {
    const parent = id.parent;
    if (ts.isBindingElement(parent) && parent.propertyName === id) return;
    if (ts.isPropertyAssignment(parent) && parent.name === id) return;
    const raw = this.symbolFor(id);
    if (!raw) return;
    const sym = this.localTargets.get(raw) ?? this.aliased(raw);
    if (!sym) return;
    const decl = this.packageDecl(sym);
    if (!decl) return;
    const isBindingName = ts.isBindingElement(parent) && parent.name === id;
    if (ts.isSourceFile(decl) || (ts.isModuleDeclaration(decl) && ts.isStringLiteral(decl.name))) {
      // The module itself (namespace import): only bare uses count, `ns.member` is attributed to the member.
      const memberAccess = (ts.isPropertyAccessExpression(parent) && parent.expression === id) || (ts.isQualifiedName(parent) && parent.left === id) || ts.isElementAccessExpression(parent) && parent.expression === id;
      if (!memberAccess && !isBindingName && !(ts.isVariableDeclaration(parent) && parent.name === id)) this.push(id, { symbol: '*', path: '*' }, 'reference');
      return;
    }
    const t = this.targetOf(sym, this.importedName(raw));
    if (!t) return;
    if (isBindingName) {
      this.push(id, t, 'import');
      return;
    }
    const { usage, args } = this.classify(id);
    this.push(id, t, usage, args);
  }
}

/** The project minus files larger than `maxBytes` (bundles, generated code), reporting each skipped one. */
export function withoutOversized(project: LoadedProject, maxBytes: number, onSkip: ((rel: string) => void) | undefined): LoadedProject {
  const fileNames = project.fileNames.filter((f) => {
    let size = 0;
    try {
      size = statSync(f).size;
    } catch {
      return true; // unreadable files surface as compiler diagnostics, not here
    }
    if (size <= maxBytes) return true;
    onSkip?.(relPosix(project.root, f));
    return false;
  });
  return fileNames.length === project.fileNames.length ? project : { ...project, fileNames };
}

/**
 * Resolve every use of `pkg` in the project through the type checker. One program is built per tsconfig,
 * so `paths` and references apply per project; a file reached by several programs is reported once.
 */
export function resolveUsages(loaded: LoadedProject, pkg: string, options: ResolveOptions = {}): CallSite[] {
  const project = withoutOversized(loaded, options.maxBytes ?? MAX_FILE_BYTES, options.onSkip);
  const inPackage = packageFileMatcher(pkg, options.packageDirs);
  const maxArg = options.maxArgChars ?? 80;
  const seen = new Set<string>();
  const sites: CallSite[] = [];
  const done = new Set<string>();
  for (const { program } of createPrograms(project, options.host)) {
    // The compiler reports forward-slash names on every OS, while project files are native paths.
    const roots = new Set(project.fileNames.map(posix));
    for (const sf of program.getSourceFiles()) {
      if (!roots.has(posix(sf.fileName))) continue;
      if (DECLARATION_FILE.test(sf.fileName) || done.has(sf.fileName)) continue;
      if (!sf.text.includes(pkg)) continue; // cheap prefilter before touching the checker
      done.add(sf.fileName);
      const r = new FileResolver(program, sf, relPosix(project.root, sf.fileName), pkg, inPackage, maxArg);
      r.run();
      for (const s of r.sites) {
        const key = `${s.file}:${s.line}:${s.column}:${s.symbol}:${s.path ?? ''}`;
        if (!seen.has(key)) {
          seen.add(key);
          sites.push(s);
        }
      }
    }
  }
  return sites.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column);
}
