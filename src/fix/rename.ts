// Codemod: rewrite uses of renamed exports of one package in a single source file.
import ts from 'typescript';
import { matchesPackage } from '../usage/scan.js';

/** One export that the new version renamed. */
export interface Rename {
  from: string;
  to: string;
}

export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

export interface RenameResult {
  /** The rewritten text (equals the input when nothing applied). */
  text: string;
  /** Number of source ranges changed. */
  edits: number;
  /** Renames that were applied at least once. */
  applied: Rename[];
  /** Human-readable notes, e.g. a local name that forced an `as` alias. */
  notes: string[];
}

const scriptKind = (file: string): ts.ScriptKind => {
  if (/\.tsx$/.test(file)) return ts.ScriptKind.TSX;
  if (/\.jsx$/.test(file)) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
};

/** A checker over just this file; module resolution is off, so import bindings stay unresolved aliases. */
function checkerFor(file: string, text: string): { sf: ts.SourceFile; checker: ts.TypeChecker } {
  const options: ts.CompilerOptions = { noResolve: true, noLib: true, allowJs: true, checkJs: false, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.Preserve };
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, scriptKind(file));
  const host: ts.CompilerHost = {
    getSourceFile: (name) => (name === file ? sf : undefined),
    getDefaultLibFileName: () => 'lib.d.ts',
    writeFile: () => undefined,
    getCurrentDirectory: () => '/',
    getDirectories: () => [],
    fileExists: (name) => name === file,
    readFile: (name) => (name === file ? text : undefined),
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
  };
  const program = ts.createProgram({ rootNames: [file], options, host });
  return { sf, checker: program.getTypeChecker() };
}

const nameText = (n: ts.ModuleExportName): string => n.text;

/** Does any identifier in the file already use this text? Renaming a binding to it could capture or shadow. */
function declaredNames(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) out.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/**
 * Rewrite imports of `pkg` (and its subpaths) that name a renamed export, and every use of the local binding.
 * - `import { old }` becomes `import { next }` and the uses follow; when `next` is already an identifier in the file,
 *   `import { next as old }` keeps every use valid instead.
 * - `import { old as x }` only changes the imported name; `import * as ns` rewrites `ns.old` and `ns.old.Member`.
 * - `export { old } from 'pkg'` becomes `export { next as old } from 'pkg'` so consumers of this file keep working.
 */
export function renameInSource(file: string, text: string, pkg: string, renames: readonly Rename[]): RenameResult {
  const map = new Map(renames.map((r) => [r.from, r.to]));
  if (map.size === 0 || !text.includes(pkg)) return { text, edits: 0, applied: [], notes: [] };
  const { sf, checker } = checkerFor(file, text);
  const taken = declaredNames(sf);
  const edits: TextEdit[] = [];
  const applied = new Map<string, Rename>();
  const notes: string[] = [];
  const apply = (from: string): string | undefined => {
    const to = map.get(from);
    if (to !== undefined) applied.set(from, { from, to });
    return to;
  };

  /** Bindings introduced by named imports that follow the rename (local identifier → rename). */
  const bindings = new Map<ts.Symbol, Rename>();
  const namespaces = new Set<ts.Symbol>();

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && matchesPackage(stmt.moduleSpecifier.text, pkg)) {
      const nb = stmt.importClause?.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) {
        const sym = checker.getSymbolAtLocation(nb.name);
        if (sym) namespaces.add(sym);
      } else if (nb && ts.isNamedImports(nb)) {
        for (const el of nb.elements) {
          const imported = nameText(el.propertyName ?? el.name);
          const to = map.get(imported);
          if (to === undefined) continue;
          apply(imported);
          const importedNode = el.propertyName ?? el.name;
          if (el.propertyName) {
            edits.push({ start: importedNode.getStart(sf), end: importedNode.end, text: to });
          } else if (taken.has(to)) {
            edits.push({ start: el.name.getStart(sf), end: el.name.end, text: `${to} as ${imported}` });
            notes.push(`${imported} → ${to}: "${to}" is already used in this file, kept the local name via "as"`);
          } else {
            edits.push({ start: el.name.getStart(sf), end: el.name.end, text: to });
            const sym = checker.getSymbolAtLocation(el.name);
            if (sym) bindings.set(sym, { from: imported, to });
          }
        }
      }
    } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) && matchesPackage(stmt.moduleSpecifier.text, pkg)) {
      const clause = stmt.exportClause;
      if (!clause || !ts.isNamedExports(clause)) continue;
      for (const el of clause.elements) {
        const imported = nameText(el.propertyName ?? el.name);
        const to = map.get(imported);
        if (to === undefined) continue;
        apply(imported);
        if (el.propertyName) edits.push({ start: el.propertyName.getStart(sf), end: el.propertyName.end, text: to });
        else edits.push({ start: el.name.getStart(sf), end: el.name.end, text: `${to} as ${imported}` });
      }
    }
  }

  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) rewriteIdentifier(n);
    else if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.name)) rewriteMember(n.expression, n.name);
    ts.forEachChild(n, visit);
  };

  const rewriteMember = (target: ts.Node, name: ts.Identifier): void => {
    if (!ts.isIdentifier(target)) return;
    const sym = checker.getSymbolAtLocation(target);
    if (!sym || !namespaces.has(sym)) return;
    const to = apply(name.text);
    if (to !== undefined) edits.push({ start: name.getStart(sf), end: name.end, text: to });
  };

  const rewriteIdentifier = (id: ts.Identifier): void => {
    if (ts.isQualifiedName(id.parent) && id.parent.right === id) {
      const left = id.parent.left;
      if (ts.isIdentifier(left)) {
        const sym = checker.getSymbolAtLocation(left);
        if (sym && namespaces.has(sym)) {
          const to = apply(id.text);
          if (to !== undefined) edits.push({ start: id.getStart(sf), end: id.end, text: to });
        }
      }
      return;
    }
    if (ts.isImportSpecifier(id.parent)) return; // handled with the import statement
    if (ts.isExportSpecifier(id.parent) && id.parent.parent.parent.moduleSpecifier) return;
    const from = [...bindings.values()].find((b) => b.from === id.text);
    if (!from) return;
    let sym: ts.Symbol | undefined;
    if (ts.isShorthandPropertyAssignment(id.parent)) sym = checker.getShorthandAssignmentValueSymbol(id.parent);
    else if (ts.isExportSpecifier(id.parent)) sym = checker.getExportSpecifierLocalTargetSymbol(id.parent);
    else sym = checker.getSymbolAtLocation(id);
    const binding = sym && bindings.get(sym);
    if (!binding) return;
    const start = id.getStart(sf);
    if (ts.isShorthandPropertyAssignment(id.parent)) edits.push({ start, end: id.end, text: `${binding.from}: ${binding.to}` });
    else if (ts.isExportSpecifier(id.parent) && !id.parent.propertyName) edits.push({ start, end: id.end, text: `${binding.to} as ${binding.from}` });
    else edits.push({ start, end: id.end, text: binding.to });
  };

  visit(sf);
  return { text: applyEdits(text, edits), edits: edits.length, applied: [...applied.values()], notes };
}

/** Apply non-overlapping edits; throws on overlap, which would corrupt the file. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  let limit = Infinity;
  for (const e of sorted) {
    if (e.end > limit) throw new Error(`overlapping edits at offset ${e.start}`);
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    limit = e.start;
  }
  return out;
}
