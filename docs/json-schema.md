# JSON report (`--format json`, schemaVersion 1)

`blast-radius <old> <new> --format json` prints one JSON document. Within a `schemaVersion` fields are only ever added, never renamed, retyped or removed; a breaking layout change bumps the version. The TypeScript types in `src/model/types.ts` (`Report` and the types it references) are the source of truth and are exported from the package.

## Top level

| Field | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | `1` | Layout version |
| `package` | string \| null | Package name, when both versions declare one |
| `from`, `to` | string | Version labels of the old and new package |
| `scanned` | boolean | `true` when a project was scanned (`--project`) |
| `summary` | object | Counters, below |
| `changes` | `ApiChange[]` | Every public API difference |
| `impacted` | `ImpactedSymbol[]` | Changed symbols that the project uses, with their sites |
| `untouched` | string[] | Changed symbols the project does not use |
| `findings` | `Finding[]` | One entry per place in your code the upgrade affects, sorted by file, line, column |
| `semantic` | `{ filesChecked, unrelated }` \| null | How the type-check ran; `null` when it did not |
| `baseline` | `{ suppressed }` | Optional, present when `--baseline` was applied: how many findings the baseline accepted and removed from `findings` (the `summary.findings` and `confirmed` counters are recomputed) |
| `ignored` | number | Optional, present when `ignore` rules of `blast-radius.config.json` or inline `blast-radius-ignore` comments removed findings from `findings`: how many (counters are recomputed like for `baseline`) |
| `transitive` | `TransitiveImpact[]` | Optional, present only when non-empty: breaking changes in dependencies whose types the package exposes (see below) |

### `transitive`

Present only when at least one dependency of the analysed package both changed its declared range between the two versions and leaks breaking changes through the package's public types. Each entry:

| Field | Meaning |
| --- | --- |
| `dependency` | Name of the dependency |
| `fromRange`, `toRange` | Range declared in `dependencies`, `peerDependencies` or `optionalDependencies` of the old and new version |
| `from`, `to` | Versions the two ranges resolve to |
| `via` | Declaration files of the analysed package that import the dependency |
| `symbols` | Names imported from the dependency (`*` for a namespace, star or bare `import()` reference; `./sub#Name` for a subpath export) |
| `breaking` | The dependency's breaking `ApiChange`s among those symbols |

The check is conservative about what it reads: only declarations reachable from the package's entry files count, and an imported symbol is assumed to be exposed even when it appears only in an internal type. These entries count as breaking for `--fail-on breaking`.

### `summary`

`total`, `breaking`, `added`, `removed`, `renamed`, `changed` count API changes. `impactedSymbols` and `callSites` count symbols and sites that touch a changed API. `findings` is the length of `findings`; `confirmed` is how many of them were proven by the type-check.

### `changes[]`

| Field | Meaning |
| --- | --- |
| `name` | Export name or `Export.member` path |
| `change` | `added`, `removed`, `renamed` or `changed` |
| `breaking` | Breaking for callers |
| `kind` | `class`, `function`, `interface`, `enum`, `type`, `variable`, `namespace` or `unknown` |
| `old`, `new` | Rendered signatures (when present) |
| `renamedTo`, `confidence` | For `renamed`: the new name and a 0..1 certainty |
| `rules` | Ids of the compatibility rules that fired |
| `reasons` | Human-readable explanations |
| `deprecated` | Deprecation message, when the change is or comes with a `@deprecated` tag |
| `notes` | Optional. Up to three release-note paragraphs from the package's own changelog (`CHANGELOG.md`, `CHANGES.md`, `HISTORY.md`, …) that mention the symbol, for the releases above `from` and up to `to`: `{ version, text, heading? }`. Absent when there is no changelog or nothing mentions the symbol; `--no-changelog` disables the lookup |

### `findings[]`

| Field | Meaning |
| --- | --- |
| `id` | Stable identifier built from location and symbol |
| `severity` | `breaking` or `deprecated` |
| `symbol`, `path` | Export name and member path below it |
| `file`, `line`, `column` | Project-relative path (forward slashes) and 1-based position |
| `engines` | `structural` (API diff), `semantic` (type-check) or both. `semantic` means the break was proven by compiling against the new version |
| `structural` | `{ change, reasons, rules?, confidence?, renamedTo?, deprecated? }` |
| `semantic` | `{ code, message }`: the TypeScript diagnostic only the new version produces |

## Example

```json
{
  "schemaVersion": 1,
  "package": "lib",
  "from": "1.0.0",
  "to": "2.0.0",
  "scanned": true,
  "summary": { "total": 1, "breaking": 1, "added": 0, "removed": 0, "renamed": 0, "changed": 1,
               "impactedSymbols": 1, "callSites": 1, "findings": 1, "confirmed": 1 },
  "changes": [{ "name": "parse", "change": "changed", "breaking": true, "kind": "function",
                "reasons": ["required parameter \"strict\" added"] }],
  "impacted": [{ "name": "parse", "change": "changed", "breaking": true, "renamedTo": null,
                 "reasons": ["required parameter \"strict\" added"],
                 "sites": [{ "file": "src/a.ts", "line": 3, "column": 3, "kind": "use" }] }],
  "untouched": [],
  "findings": [{ "id": "src/a.ts:3:3:TS2554", "severity": "breaking", "symbol": "parse", "path": "parse",
                 "file": "src/a.ts", "line": 3, "column": 3, "engines": ["structural", "semantic"],
                 "structural": { "change": "changed", "reasons": ["required parameter \"strict\" added"] },
                 "semantic": { "code": 2554, "message": "Expected 2 arguments, but got 1." } }],
  "semantic": { "filesChecked": 1, "unrelated": 0 }
}
```

# SARIF (`--format sarif`)

SARIF 2.1.0 for GitHub code scanning. Rules:

| Rule | Level | Raised when |
| --- | --- | --- |
| `BR001` | error | The API diff found a breaking change to a symbol your code uses |
| `BR002` | error | The project no longer type-checks against the new version (diagnostic in the message) |
| `BR003` | warning | The new version deprecates a symbol your code uses |

Locations are project-relative; pass `--sarif-prefix <dir>` when the project is a subdirectory of the repository. Each result carries a `blastRadius/v1` partial fingerprint that is stable across runs, so code scanning tracks alerts rather than re-opening them.
