# Changelog

## 1.0.0 - 2026-12-04

First stable release. blast-radius is now a strict TypeScript rewrite of the original JavaScript prototype, built around two engines that feed one report.

### Analysis

- Structural API diff built on the TypeScript compiler API: public API extraction for every subpath export (`exports` conditions, `typesVersions`, `types`, `main` with a sibling `.d.ts`), alias and re-export resolution, overloads, type parameters, members, enum values and `@deprecated` tags.
- Compatibility rules decided with the checker's assignability relation, variance-aware, with rename detection and confidence scores.
- Virtual upgrade type-check: the project is compiled in memory against the new version and only new diagnostics that touch the package are reported, mapped back to call sites.
- Usage scanner for `tsconfig` projects (paths, project references), JavaScript projects and npm, pnpm and yarn workspaces.
- Findings record which engine produced them; breaking changes in transitive types, changelog excerpts and `--fix` codemods are supported.

### Registry and cache

- npm registry client honouring `.npmrc`, sha512 integrity checks, a content-addressed cache and automatic `@types/<name>` fallback; `file:` and local path specs.
- Diff cache keyed by a content hash of both package versions, and parallel workspace analysis with `--jobs`.

### Output and CI

- Terminal, Markdown, JSON (`schemaVersion: 1`, see `docs/json-schema.md`), SARIF 2.1.0, HTML and GitHub annotation formats; `--fail-on` for exit codes.
- Baselines (`--baseline`, `--write-baseline`) and a `blast-radius.config.json` file with a JSON Schema; `blast-radius init` scaffolds the config and the workflow.
- GitHub Action: lockfile diff for npm, pnpm and yarn, sticky PR comment, optional SARIF upload and baseline input.
- Static documentation site published to GitHub Pages with case studies produced by the real CLI.

### Tooling

- Node 20 and 22 on Ubuntu and Windows in CI; an opt-in real-world e2e suite and `npm run bench`.
