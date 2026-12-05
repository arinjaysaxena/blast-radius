# blast-radius

> Before you bump a dependency, see exactly which lines of **your** code it breaks, type-checked against the new version, without installing it.

Dependabot opens a PR that says `commander 11.1.0 → 12.1.0` and the changelog is long. CI may or may not catch the break: tests rarely cover every call site, and types only fail once the upgrade is installed and compiled. blast-radius answers the question directly: **which of my call sites are affected, and why.**

```text
$ blast-radius commander@11.1.0 commander@12.1.0 --project .

commander 11.1.0 → 12.1.0   8 API changes · 4 breaking · 2 affected call sites

✖ src/cli.ts:6:9  Command.addHelpCommand  BREAKING
    no remaining overload accepts (enableOrNameAndArgs?: string | boolean | undefined, description?: string | undefined): Command
    deprecated: since v12, instead use helpCommand
    4 │ const verbose = new Option('-v, --verbose', 'more output');
    5 │ program.addOption(verbose);
  > 6 │ program.addHelpCommand('help [cmd]', 'show help');
      │         ^^^^^^^^^^^^^^

✖ src/cli.ts:7:21  Option.fullDescription  BREAKING  type error TS2551
    Property 'fullDescription' does not exist on type 'Option'. Did you mean 'description'?
    member "fullDescription" removed
    5 │ program.addOption(verbose);
    6 │ program.addHelpCommand('help [cmd]', 'show help');
  > 7 │ console.log(verbose.fullDescription());
      │                     ^^^^^^^^^^^^^^^

2 findings, 1 confirmed by the type-check.
```

Two independent engines feed one report, and every finding names which one produced it:

- **API diff (structural)** extracts the public API of both versions with the TypeScript compiler API and classifies each change with the type checker's assignability relation. It explains *what changed*.
- **Virtual upgrade type-check (semantic)** compiles your project in memory with the package resolved to the *new* version (from the fetched tarball) and reports only the diagnostics that are new compared with the old version. It proves *it breaks here* (`type error TS2551` above).

## Install

Requires Node 20 or newer.

```sh
git clone https://github.com/arinjaysaxena/blast-radius
cd blast-radius && npm install && npm run build
node dist/cli.js
```

Run it with no arguments to print the usage line.

## Usage

```sh
blast-radius <old> <new> [options]
```

`<old>` and `<new>` are either package directories (with a `package.json` that points at its types) `file:` specs, or npm specs such as `lodash@4.17.20`. Specs are fetched from the registry configured in your `.npmrc` (including scoped registries and auth tokens), verified against their sha512 integrity, and kept in a content-addressed cache (`$XDG_CACHE_HOME/blast-radius`, `%LOCALAPPDATA%` on Windows), so repeat runs work offline. Packages without bundled types use the matching `@types/<name>` automatically.

| Option | Meaning |
| --- | --- |
| `--project dir` | Scan this project for call sites of changed symbols |
| `--format text\|md\|json\|sarif\|html\|github\|junit\|codequality\|csv\|checkstyle\|sonarqube\|azure\|teamcity` | Terminal report with code frames (default), Markdown, a self-contained HTML page with a sortable table, JSON ([schema](docs/json-schema.md)), SARIF 2.1.0 for code scanning, GitHub workflow commands (`::error file=…`) that annotate the pull request from a plain `run:` step, JUnit XML (breaking findings fail, deprecations are skipped) for CI test-report views, or GitLab Code Quality JSON (`codequality`, declare it under `artifacts:reports:codequality`), or CSV (`csv`, one row per finding, spreadsheet formulas neutralised), or Checkstyle XML (`checkstyle`, for Jenkins Warnings NG and reviewdog), or SonarQube generic external issues (`sonarqube`, pass the file as `sonar.externalIssuesReportPaths`), or Azure Pipelines logging commands (`azure`, `##vso[task.logissue …]` issues with file and line, plus a `blastRadiusBreaking` output variable), or TeamCity service messages (`teamcity`, `##teamcity[inspection …]` for the Inspections tab and a `blastRadiusBreaking` statistic) |
| `--sarif-prefix dir` | Directory of `--project` relative to the repository root, so SARIF and `github` annotation paths match the repo |
| `--out file` | Write the report to a file instead of stdout |
| `--fail-on breaking\|deprecated\|none` | Exit with status 1 at this severity (`--fail-on-breaking` is an alias for `breaking`) |
| `--color`, `--no-color` | Force or disable ANSI colour (default: on for terminals; honours `NO_COLOR`) |
| `--offline` | Resolve specs from the local cache only |
| `--no-types-fallback` | Do not look for `@types/<name>` when a package ships no types |
| `--no-transitive` | Skip the comparison of dependencies whose types the package exposes to its users |
| `--no-changelog` | Skip the lookup of release notes (`CHANGELOG.md`, `CHANGES.md`, `HISTORY.md`, …) that mention changed symbols |
| `--no-cache` | Do not reuse or store the diff of these two versions. Diffs are cached by a hash of both declaration trees, the TypeScript version and the engine version, next to the package cache (`BLAST_RADIUS_CACHE`) |
| `--watch` | Keep running: analyse once, then re-run whenever a local `<old>`/`<new>` package or the `--project` directory changes (debounced; `node_modules`, `.git` and the `--out` file are ignored). Needs a local package; with `--format json`, `sarif` or `html` it needs `--out`. Ctrl-C stops it |
| `--fix` | Preview a unified diff that updates your code for renamed exports: the import, every use of the local binding, `ns.old` member access and `export … from` re-exports. Needs `--project`. Nothing is written unless you add `--write`. Renames below the confidence threshold and member renames are listed as skipped. With `--format json`, `sarif` or `html` the diff goes to stderr |
| `--baseline file` | Accept the findings listed in `file` (needs `--project`). Only findings that are not in the baseline are reported, and only they count for `--fail-on`, so a team can adopt the check on a codebase that already has known breaks. Entries are keyed by package, severity, symbol path and file, not by line, so edits do not resurrect them. A missing or malformed file is an error (exit 2). The JSON report gets `baseline: { suppressed }` |
| `--write-baseline` | With `--baseline`: record the current findings in the file (keeping entries of other packages) instead of filtering by it, and exit 0 |
| `--write` | With `--fix`: apply the rewrite. A file that changed since it was planned is left alone |
| `--fix-min-confidence n` | Lowest rename confidence (0 to 1) that `--fix` rewrites; default 0.7 |
| `--config file` / `--no-config` | Read defaults and ignore rules from this file instead of `blast-radius.config.json` (looked up in `--project`, then the current directory), or skip it. See [Configuration](#configuration) |
| `--max-files n` | Scan at most `n` project files |
| `--jobs n` | Analyse up to `n` monorepo workspaces in parallel threads (default: spare CPU cores; `1` disables threads) |
| `-V, --version` | Print the installed version |
| `-h, --help` | Print usage |

### Try it

```sh
mkdir -p /tmp/br/old /tmp/br/new /tmp/br/proj/src
echo '{"name":"acme-http","version":"1.0.0","types":"index.d.ts"}' > /tmp/br/old/package.json
echo '{"name":"acme-http","version":"2.0.0","types":"index.d.ts"}' > /tmp/br/new/package.json
printf 'export function get(url: string): Promise<string>;\nexport function fetchJson(url: string): Promise<unknown>;\nexport function legacy(): void;\n' > /tmp/br/old/index.d.ts
printf 'export function get(url: string, opts: { timeout: number }): Promise<string>;\nexport function getJson(url: string): Promise<unknown>;\n' > /tmp/br/new/index.d.ts
printf "import { get, fetchJson, legacy } from 'acme-http';\nlegacy();\nfetchJson('/a');\nget('/b');\n" > /tmp/br/proj/src/app.ts
node dist/cli.js /tmp/br/old /tmp/br/new --project /tmp/br/proj --no-color
```

Output (add `--format md` for the Markdown used in PR comments):

```text
acme-http 1.0.0 → 2.0.0   3 API changes · 3 breaking · 6 affected call sites

✖ src/app.ts:1:10  get  BREAKING
    required parameter "opts" added
  > 1 │ import { get, fetchJson, legacy } from 'acme-http';
      │          ^^^

✖ src/app.ts:1:15  fetchJson  BREAKING  type error TS2305
    Module '"acme-http"' has no exported member 'fetchJson'.
    renamed to "getJson" (confidence 0.65)
  > 1 │ import { get, fetchJson, legacy } from 'acme-http';
      │               ^^^^^^^^^

✖ src/app.ts:1:26  legacy  BREAKING  type error TS2305
    Module '"acme-http"' has no exported member 'legacy'.
    removed from the public API
  > 1 │ import { get, fetchJson, legacy } from 'acme-http';
      │                          ^^^^^^

✖ src/app.ts:2:1  legacy  BREAKING
    removed from the public API
    1 │ import { get, fetchJson, legacy } from 'acme-http';
  > 2 │ legacy();
      │ ^^^^^^

✖ src/app.ts:3:1  fetchJson  BREAKING
    renamed to "getJson" (confidence 0.65)
    1 │ import { get, fetchJson, legacy } from 'acme-http';
    2 │ legacy();
  > 3 │ fetchJson('/a');
      │ ^^^^^^^^^

✖ src/app.ts:4:1  get  BREAKING  type error TS2554
    Expected 2 arguments, but got 1.
    required parameter "opts" added
    2 │ legacy();
    3 │ fetchJson('/a');
  > 4 │ get('/b');
      │ ^^^

6 findings, 3 confirmed by the type-check.
```

### Configuration

Put a `blast-radius.config.json` in the project (or the directory you run from) to keep flags out of scripts. Every key is optional, unknown keys are errors, and flags on the command line always win:

```json
{
  "$schema": "https://raw.githubusercontent.com/arinjaysaxena/blast-radius/main/docs/config.schema.json",
  "failOn": "breaking",
  "format": "github",
  "transitive": false,
  "baseline": ".blast-radius-baseline.json",
  "ignore": {
    "files": ["**/*.test.ts", "src/generated/**"],
    "symbols": ["ZodError.*", "legacy*"]
  }
}
```

`format`, `failOn`, `offline`, `typesFallback`, `changelog`, `transitive`, `cache`, `maxFiles` and `jobs` mirror the flags of the same name (`typesFallback: false` is `--no-types-fallback`). `baseline` is resolved relative to the config file. `ignore.files` globs match paths relative to the project; `ignore.symbols` globs match the member path below the export (`*` stays within one segment, `**` crosses `/` or `.`, `{a,b}` alternates). `blast-radius init [dir]` writes a starter `blast-radius.config.json` (a `breaking` gate, tests and generated code ignored); `--workflow` also writes `.github/workflows/blast-radius.yml` for the GitHub Action, and existing files are left alone unless you pass `--force`. The optional `$schema` key points editors at [docs/config.schema.json](docs/config.schema.json) for completion and validation. Ignored findings are removed from the report and from `--fail-on`; the report records how many in `ignored`.

To silence one location instead of a pattern, comment it in the analysed code: `// blast-radius-ignore-line` (findings on that line), `// blast-radius-ignore-next-line` (findings on the next line) or `// blast-radius-ignore-file` (every finding in the file; `/* … */` works too). Words after the directive restrict it to matching member paths, and a trailing `-- reason` is free text: `// blast-radius-ignore-next-line z.nativeEnum -- tracked in #412`. Suppressed findings count towards `ignored` like config rules. An import specifier is its own finding, so silence it separately from the calls.

## GitHub Action

On a pull request the action diffs the lockfile (`package-lock.json`, `pnpm-lock.yaml` or `yarn.lock`) against the base commit, finds every direct dependency whose resolved version changed, analyses each bump and keeps **one sticky comment** up to date: a summary table plus a collapsible section per package. It works on Dependabot and Renovate pull requests with the default `GITHUB_TOKEN`. When nothing changed it stays silent (and refreshes an existing comment).

```yaml
on: pull_request
permissions:
  contents: read
  pull-requests: write
  security-events: write   # only for sarif-upload
jobs:
  blast-radius:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0     # the base commit must be available
      - uses: arinjaysaxena/blast-radius@main
        with:
          sarif-upload: 'true'
          fail-on-breaking: 'false'
```

To analyse one specific upgrade instead, pass `old` and `new` (for example `old: acme-http@1.0.0`, `new: acme-http@2.0.0`).

Inputs: `old`, `new`, `project` (default `.`), `lockfile` (detected when empty), `include-dev` (default `true`), `sarif-upload` (upload to code scanning, one category per package), `sarif-file` (also write the SARIF there), `baseline` (a file written by `--write-baseline`; its findings are accepted, so only new ones are reported and fail the job), `token` (default `github.token`), `fail-on-breaking`, `dry-run` (print the comment instead of posting it). The report is also written to the job summary, and the action sets the outputs `breaking` (number of breaking findings after the baseline) and `comment` (`created`, `updated`, `skipped` or `none`) for later steps.

## How it works

1. **Resolve.** `name@range` is looked up in the registry from your `.npmrc`, the tarball is checked against its sha512 integrity and unpacked into a content-addressed cache. `file:` and local paths work too; packages without bundled types use `@types/<name>`.
2. **Extract.** Entry points follow Node and TypeScript rules: `exports` conditions and subpaths, `typesVersions`, `types`/`typings`, then `main` with a sibling `.d.ts`. Every subpath export is its own module. Script-style typings (`declare module 'fs'` blocks, as in `@types/node` and date-fns 2) are read module by module.
3. **Diff.** Both versions are loaded into one `ts.Program` under synthetic roots and compared with the checker: parameters, return types, members, enums, overloads, type-parameter constraints, variance-aware. Removed and added symbols are paired into renames with a confidence score, and `@deprecated` tags are reported without being counted as breaking. The full rule table is in [docs/DESIGN.md](docs/DESIGN.md).
4. **Map.** Your `tsconfig.json` (paths, project references, npm/pnpm/yarn workspaces; `allowJs` for JavaScript projects) is loaded and every use of the package is resolved through the checker back to the exported symbol, including destructuring, namespace imports and method chains.
5. **Upgrade check.** A custom compiler host resolves the package to the cached new version while everything else resolves normally. Diagnostics that appear only with the new version, on lines that touch the package, become semantic findings and are merged with the structural ones.
6. **Transitive impact.** Dependencies imported by the package's public declarations leak their types to your code. When such a dependency's declared range changed between the two versions, both ranges are resolved, diffed, and the breaking changes among the symbols the package imports are reported, even if the package's own API did not change.

## Benchmarks

`npm run bench` times the stages on real packages (cold registry fetch excluded; Node 22, one core of a CI container). The `diff` column is the checker-based comparison of both complete versions:

| Upgrade | Entry modules | Changes | Breaking | Read | Diff |
| --- | --- | --- | --- | --- | --- |
| zod 3.23.8 → 4.0.0 | 91 | 2419 | 241 | 34 ms | 3.6 s |
| commander 11.1.0 → 12.1.0 | 4 | 8 | 4 | <1 ms | 0.13 s |
| uuid 8.3.2 → 9.0.1 | 2 | 0 | 0 | 1 ms | 0.04 s |
| date-fns 2.30.0 → 3.6.0 | 607 | 2683 | 1922 | 0.9 s | 4.9 s |
| @types/node 18.19.0 → 20.11.0 | 2 | 114 | 74 | 12 ms | 21.7 s |
| chalk 4.1.2 → 5.3.0 | 2 | 30 | 7 | <1 ms | 0.04 s |

date-fns 3 dropped default exports and the `esm/` deep paths, which is why that row is so large: those are real breaking changes for code that imports them.

## Roadmap

See [PLAN.md](PLAN.md): the docs site is built by `npm run docs:build` and published to GitHub Pages from CI.

## Development

```sh
npm install
npm test            # offline; fixture packages on disk
npm run lint
npm run typecheck
npm run build
npm run test:e2e    # opt-in, needs network: zod, commander, uuid, date-fns, @types/node, chalk
npm run bench       # opt-in, needs network: timings table above
npm run docs:build  # static docs site into site-dist/ (README, docs, case studies run through the CLI)
```

## License

MIT
