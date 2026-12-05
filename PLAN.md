# blast-radius plan

Status: v1.0.0 released; working on roadmap. Spec: [docs/DESIGN.md](docs/DESIGN.md).

v0.1 was a JavaScript prototype. v1 is a rewrite in strict TypeScript with two engines (structural API diff and a virtual upgrade type-check), a registry client with cache, SARIF output and a lockfile-aware GitHub Action.

Rules for v1:
- Work through the milestones in order; one or two tasks per working session, each a complete, tested change.
- v1 ships only when **every acceptance criterion** below passes and not before 2026-12-04.
- After v1 ships, keep going down the Roadmap section. There is always a next task.

## Milestone 1: TypeScript foundation (2026-11-27)
- [x] Add TypeScript strict config, tsup build, vitest, typescript-eslint; CI matrix Node 20/22 on Ubuntu and Windows
- [x] Port `model/` types and `report/` (markdown, json) to TS with tests
- [x] Port `extract/` to TS, keeping all existing behaviour covered by tests

## Milestone 2: real extraction (2026-11-28)
- [x] Entry resolution: `exports` conditions and subpaths, `typesVersions`, `types`, `main` + sibling `.d.ts`; one module per subpath export
- [x] Resolve aliases and re-exports (`export *`, `export { a as b }`, `export =`); capture overloads, type params, members, enum values, JSDoc `@deprecated`
- [x] Fixture packages for each pattern under `test/fixtures/packages/`

## Milestone 3: checker-based diff (2026-11-29)
- [x] Load old and new versions into one program under synthetic roots; wrap `isTypeAssignableTo` with a fallback and a guard test
- [x] Compatibility rules table from DESIGN.md (parameters, returns, members, enums, overloads, constraints), variance-aware
- [x] Rename detection with confidence scoring; deprecation reporting

## Milestone 4: registry + cache (2026-11-30)
- [x] npm registry client honouring `.npmrc`, tarball download with sha512 integrity check, content-addressed cache
- [x] Automatic `@types/<name>` fallback; `file:` and local path specs
- [x] Port and delete the remaining JavaScript; repo is TypeScript only

## Milestone 5: usage scanner (2026-12-01)
- [x] tsconfig loading (paths, project references), JS projects via allowJs
- [x] Workspace discovery for npm, pnpm and yarn monorepos
- [x] Resolve imports, requires, subpaths and method chains back to package symbols; record call sites with argument info

## Milestone 6: virtual upgrade type-check (2026-12-02)
- [x] Overlay `CompilerHost` resolving the package to the cached new version
- [x] Old-vs-new diagnostic delta limited to reachable files; map diagnostics to call sites
- [x] Merge structural and semantic findings into one report with per-finding provenance

## Milestone 7: outputs + Action (2026-12-03)
- [x] Terminal renderer with code frames and `--fail-on`
- [x] SARIF 2.1.0 output; JSON schema doc (`docs/json-schema.md`)
- [x] Action: lockfile diff (npm, pnpm, yarn) → analysis per bumped package → sticky comment + optional SARIF upload

## Milestone 8: v1 release (2026-12-04)
- [x] Opt-in real-world e2e suite (zod, commander, uuid, date-fns, @types/node, chalk) and `npm run bench`
- [x] README rewrite: pitch, real example output, install, CLI reference, Action usage, how it works, benchmarks
- [x] CHANGELOG, version 1.0.0, release notes

### v1 acceptance criteria
- [x] No `.js` sources left in `src/`; `tsc --noEmit` clean in strict mode
- [x] Golden tests cover every rule in the compatibility table
- [x] Semantic engine flags a real type error introduced by an upgrade in a fixture project
- [x] Works on a pnpm monorepo fixture and a plain JS fixture
- [x] SARIF validates against the 2.1.0 schema
- [x] Action dry-run test produces the expected comment for a Dependabot-style lockfile diff
- [x] CI green on Node 20 and 22, Ubuntu and Windows

## Roadmap (after v1, keep working down this list)
- [x] `--fix`: codemods for renamed exports, dry run by default (`--write` applies); built on the TypeScript compiler API
- [x] Transitive impact: flag breaking changes in dependencies of dependencies that leak through public types (`--no-transitive` to skip)
- [x] Changelog cross-reference: attach the release-notes paragraph that mentions each changed symbol
- [x] Watch mode for local package development (`--watch` against a linked package)
- [x] HTML report with a sortable table and inline code (`--format html`)
- [x] Performance: diff cache keyed by a content hash of both package versions (covers `@types` merges and local paths)
- [x] Analyse every workspace that depends on the package, with repository-relative paths in the report
- [x] Performance: parallel workspaces (worker threads, `--jobs`)
- [x] Docs site generator (`npm run docs:build`): README sections, JSON schema and design doc rendered to static HTML, with case-study reports produced by the real CLI from repository fixtures
- [x] Publish the docs site to GitHub Pages from CI (`.github/workflows/pages.yml`); case studies for `--fix` and pnpm monorepos
- [x] Case studies for real npm upgrades (commander 11→12, chalk 4→5) built from the opt-in network cache (`npm run docs:build -- --registry`, used by the Pages workflow)
- [x] Baselines: `--baseline <file>` accepts known findings so only new ones are reported and fail `--fail-on`; `--write-baseline` records them
- [x] Action `baseline` input: accepted findings are dropped from the sticky comment and from `fail-on-breaking`
- [x] `--format github`: workflow-command annotations (`::error file=…,line=…`) so findings annotate a PR without a SARIF upload
- [x] Config file: `blast-radius.config.json` in the project with defaults for the CLI flags and `ignore` patterns for symbols and files
- [x] JSON Schema for `blast-radius.config.json` (`docs/config.schema.json`, `$schema` key), kept in sync with the parser by a test
- [x] `blast-radius init`: scaffold the config file and, with `--workflow`, the Action workflow (never overwrites without `--force`)
- [x] `--version` / `-V`: print the installed version (read from the shipped package.json)
- [x] `--format junit`: JUnit XML so GitLab, Jenkins, CircleCI and Azure Pipelines show findings in their test-report views
- [x] Action: write the report to the job summary and expose `breaking` and `comment` step outputs
- [x] `--format codequality`: GitLab Code Quality JSON (`artifacts:reports:codequality`) so findings appear in the merge request widget and diff
- [x] `--format csv`: one row per finding for spreadsheets and scripts, RFC 4180 quoting, formula-neutralised cells
- [x] `--format checkstyle`: Checkstyle XML for Jenkins Warnings NG, reviewdog and SonarQube imports
- [x] Inline suppressions: `// blast-radius-ignore-line`, `-next-line` and `-file` comments (optional symbol globs and `-- reason`) drop findings from the report and `--fail-on`
- [x] `--format sonarqube`: SonarQube/SonarCloud generic external issues; one `OUTPUT_FORMATS` registry now drives the CLI, config parser, error messages and a schema-sync test
- [x] `--format azure`: Azure Pipelines `##vso[task.logissue]` commands with file, line and rule code, plus the `blastRadiusBreaking` output variable
- [x] `--format teamcity`: TeamCity `inspectionType`/`inspection` service messages with correct escaping, plus a `blastRadiusBreaking` build statistic
