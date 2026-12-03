// Pure data model shared by every stage of the pipeline. No behaviour lives here.

/** Kinds of exported symbol the extractor distinguishes. */
export type ApiKind = 'class' | 'function' | 'interface' | 'enum' | 'type' | 'variable' | 'namespace' | 'unknown';

export interface ApiTypeParam {
  name: string;
  constraint?: string;
  default?: string;
}

export interface ApiParameter {
  name: string;
  type: string;
  optional: boolean;
  rest: boolean;
}

/** One call or construct signature. */
export interface ApiSignature {
  /** Rendered signature, e.g. `<T>(input: T, strict?: boolean): string`. */
  text: string;
  construct: boolean;
  typeParams: ApiTypeParam[];
  parameters: ApiParameter[];
  returnType: string;
}

export type MemberKind = 'property' | 'method' | 'accessor';
export type Visibility = 'public' | 'protected';

/** A property, method or accessor of a class or interface. */
export interface ApiMember {
  name: string;
  qualifiedName: string;
  kind: MemberKind;
  type: string;
  optional: boolean;
  readonly: boolean;
  static: boolean;
  visibility: Visibility;
  deprecated?: Deprecation;
}

export interface ApiEnumMember {
  name: string;
  /** Constant value, or `undefined` when it is computed. */
  value?: string | number;
}

/** A JSDoc `@deprecated` tag; `message` is empty when the tag has no text. */
export interface Deprecation {
  message: string;
}

/** One exported symbol: its kind and a normalised signature string, plus structured detail. */
export interface ApiSymbol {
  kind: ApiKind;
  signature: string;
  /** `pkg#Name`; members extend it (`pkg#ZodString.email`). Absent when the package name is unknown. */
  qualifiedName?: string;
  signatures?: ApiSignature[];
  typeParams?: ApiTypeParam[];
  members?: ApiMember[];
  enumMembers?: ApiEnumMember[];
  deprecated?: Deprecation;
  since?: string;
}

/** The public API of one package version, keyed by export name. */
export type ApiMap = Record<string, ApiSymbol>;

export type ChangeKind = 'added' | 'removed' | 'renamed' | 'changed';

/** One difference between two versions of the public API. */
/** A paragraph of the package's own release notes that mentions a changed symbol. */
export interface ChangelogNote {
  /** Release the note appears under, e.g. `2.0.0`. */
  version: string;
  /** Whitespace-collapsed note text without the list bullet, truncated. */
  text: string;
  /** Sub-heading the note sits under in that release, e.g. `Breaking changes`. */
  heading?: string;
}

export interface ApiChange {
  name: string;
  change: ChangeKind;
  breaking: boolean;
  kind: ApiKind;
  old?: string;
  new?: string;
  renamedTo?: string;
  reasons: string[];
  /** Ids from the compatibility rules table that fired (checker-based engine only). */
  rules?: string[];
  /** 0..1 certainty that a `renamed` change really is a rename (checker-based engine only). */
  confidence?: number;
  /** Deprecation message when the change is, or comes with, a new `@deprecated` tag. */
  deprecated?: string;
  /** Release-note paragraphs that mention this symbol (absent when the package has no changelog or none mention it). */
  notes?: ChangelogNote[];
}

export interface DiffSummary {
  total: number;
  breaking: number;
  added: number;
  removed: number;
  renamed: number;
  changed: number;
}

export type SiteKind = 'import' | 'use';

/** How a symbol is used at a site (checker-based scanner only). */
export type UsageKind = 'import' | 'call' | 'construct' | 'reference' | 'type' | 'extends' | 'implements';

/** A place in the user's project that references a symbol of the analysed package. */
export interface CallSite {
  file: string;
  line: number;
  column: number;
  /** Exported name from the package; `default` for default imports, `*` for bare namespace use. */
  symbol: string;
  kind: SiteKind;
  text: string;
  /** Member path below the export, e.g. `Store.fetch` (checker-based scanner only). */
  path?: string;
  /** Module specifier the symbol was imported from, when known, e.g. `pkg/sub`. */
  module?: string;
  usage?: UsageKind;
  /** Source text of each argument for calls and constructions, truncated. */
  args?: string[];
}

export interface ImpactedSymbol {
  name: string;
  change: ChangeKind;
  breaking: boolean;
  renamedTo: string | null;
  reasons: string[];
  sites: Pick<CallSite, 'file' | 'line' | 'column' | 'kind'>[];
}

/** Which analysis produced a finding: the API diff explains what changed, the type-check proves it breaks here. */
export type Engine = 'structural' | 'semantic';
export type FindingSeverity = 'breaking' | 'deprecated';

/** What the structural engine knows about the change behind a finding. */
export interface StructuralEvidence {
  change: ChangeKind;
  reasons: string[];
  rules?: string[];
  confidence?: number;
  renamedTo?: string;
  deprecated?: string;
}

/** A compiler diagnostic that appears only when the project is compiled against the new version. */
export interface SemanticEvidence {
  /** TypeScript diagnostic code, e.g. 2339. */
  code: number;
  message: string;
}

/** One place in the user's code that an upgrade affects, with the evidence from each engine that saw it. */
export interface Finding {
  id: string;
  severity: FindingSeverity;
  /** Exported name from the package. */
  symbol: string;
  /** Member path below the export (equals `symbol` for the export itself). */
  path: string;
  file: string;
  line: number;
  column: number;
  /** Engines that reported this location; `semantic` means the type-check proved the break. */
  engines: Engine[];
  structural?: StructuralEvidence;
  semantic?: SemanticEvidence;
}

/** How the semantic engine ran; absent from reports of analyses that did not scan a project. */
export interface SemanticRun {
  filesChecked: number;
  /** New diagnostics ignored because no package usage sits on their lines. */
  unrelated: number;
}

export interface ReportSummary extends DiffSummary {
  impactedSymbols: number;
  callSites: number;
  /** Findings in `Report.findings`. */
  findings: number;
  /** Findings whose break was proven by the semantic engine. */
  confirmed: number;
}

/**
 * Breaking changes in a dependency of the analysed package whose types the package exposes. Users never import the
 * dependency themselves, but its types reach their code through the package's public declarations.
 */
export interface TransitiveImpact {
  dependency: string;
  /** Declared range in the old and new version of the analysed package. */
  fromRange: string;
  toRange: string;
  /** Versions the two ranges resolve to. */
  from: string;
  to: string;
  /** Declaration files of the analysed package (relative paths) that import the dependency. */
  via: string[];
  /** Symbols those files import from the dependency; `*` means a whole module. */
  symbols: string[];
  /** Breaking changes of the dependency among those symbols. */
  breaking: ApiChange[];
}

/** The complete, serialisable result of one analysis. */
export interface Report {
  /** Version of the JSON layout (`docs/json-schema.md`); fields are only added within a version. */
  schemaVersion: 1;
  package: string | null;
  from: string;
  to: string;
  scanned: boolean;
  summary: ReportSummary;
  changes: ApiChange[];
  impacted: ImpactedSymbol[];
  untouched: string[];
  findings: Finding[];
  semantic: SemanticRun | null;
  /** Breaking changes that reach users through a dependency's types; absent when none were analysed or found. */
  transitive?: TransitiveImpact[];
  /** Present when a baseline was applied (`--baseline`): `findings` no longer lists the accepted ones. */
  baseline?: { suppressed: number };
  /** Present when `ignore` rules of the config file removed findings: how many. */
  ignored?: number;
}
