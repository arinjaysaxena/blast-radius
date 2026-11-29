// Compiler host that resolves one package (and its subpaths) to a chosen directory, e.g. a cached version.
import ts from 'typescript';
import { resolve } from 'node:path';
import { matchesPackage } from '../usage/scan.js';

/** A path no real project can contain; the package appears at `<VIRTUAL_ROOT>/node_modules/<pkg>`. */
const VIRTUAL_ROOT = '/__blast_radius_overlay__';

const posix = (p: string): string => p.replace(/\\/g, '/');

export interface OverlayOptions {
  /** Package name whose imports are redirected. */
  pkg: string;
  /** Directory holding the package (the one containing its `package.json`). */
  packageDir: string;
}

/**
 * Wrap `base` so that `pkg` and `pkg/*` resolve into `packageDir` using the compiler's own resolution rules
 * (`exports`, `typesVersions`, `types`...). Every other specifier resolves normally from the user's tree.
 */
export function createOverlayHost(options: ts.CompilerOptions, overlay: OverlayOptions, base: ts.CompilerHost = ts.createCompilerHost(options, true)): ts.CompilerHost {
  const realDir = posix(resolve(overlay.packageDir)).replace(/\/+$/, '');
  const virtualDir = `${VIRTUAL_ROOT}/node_modules/${overlay.pkg}`;
  const toReal = (p: string): string => (p === virtualDir || p.startsWith(`${virtualDir}/`) ? realDir + p.slice(virtualDir.length) : p);
  // Resolution runs against a virtual tree whose only content is the package, mapped onto the real directory.
  const virtualFs: ts.ModuleResolutionHost = {
    fileExists: (f) => base.fileExists(toReal(f)),
    readFile: (f) => base.readFile(toReal(f)),
    directoryExists: (d) => (d === VIRTUAL_ROOT || d === `${VIRTUAL_ROOT}/node_modules` ? true : (base.directoryExists?.(toReal(d)) ?? false)),
    realpath: (p) => p,
    getCurrentDirectory: () => VIRTUAL_ROOT,
    getDirectories: () => [],
  };

  const resolveOne = (name: string, containingFile: string, mode: ts.ResolutionMode, redirected: ts.ResolvedProjectReference | undefined): ts.ResolvedModuleWithFailedLookupLocations => {
    if (!matchesPackage(name, overlay.pkg)) {
      return ts.resolveModuleName(name, containingFile, options, base, undefined, redirected, mode);
    }
    const r = ts.resolveModuleName(name, `${VIRTUAL_ROOT}/__importer__.ts`, options, virtualFs, undefined, redirected, mode);
    const m = r.resolvedModule;
    if (!m) return r;
    // `isExternalLibraryImport` keeps the compiler treating the package as node_modules code (no emit, no root file).
    return { ...r, resolvedModule: { ...m, resolvedFileName: toReal(m.resolvedFileName), isExternalLibraryImport: true } };
  };

  const host: ts.CompilerHost = Object.create(base) as ts.CompilerHost;
  host.resolveModuleNameLiterals = (literals, containingFile, redirected, _opts, containingSourceFile) =>
    literals.map((lit) => resolveOne(lit.text, containingFile, ts.getModeForUsageLocation(containingSourceFile, lit, options), redirected));
  return host;
}
