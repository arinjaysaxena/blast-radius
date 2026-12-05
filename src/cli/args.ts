// Command-line argument parsing for the blast-radius CLI.
import { parseSpec } from '../registry/resolver.js';

export type OutputFormat = 'text' | 'md' | 'json' | 'sarif' | 'html' | 'github' | 'junit' | 'codequality' | 'csv' | 'checkstyle';
export type FailOn = 'none' | 'deprecated' | 'breaking';
export type ColorMode = 'auto' | 'always' | 'never';

export interface CliOptions {
  old: string;
  new: string;
  project: string | null;
  format: OutputFormat;
  out: string | null;
  /** Project directory relative to the repository root, for SARIF artifact paths. */
  sarifPrefix: string;
  /** Severity that makes the process exit with status 1. */
  failOn: FailOn;
  color: ColorMode;
  /** Resolve registry specs from the local cache only. */
  offline: boolean;
  /** Do not merge `@types/<name>` into packages that ship no declarations. */
  noTypesFallback: boolean;
  /** Maximum number of project files to scan. */
  maxFiles: number | null;
  /** Monorepo workspaces analysed in parallel; null picks one per spare CPU core. */
  jobs: number | null;
  /** Attach release-note paragraphs from the package changelog to each change. */
  changelog: boolean;
  /** Compare dependencies whose types the package exposes to its users. */
  transitive: boolean;
  /** Do not read or write the cached diff of the two versions. */
  noCache: boolean;
  /** Re-run whenever a local package or the project changes. */
  watch: boolean;
  /** Preview codemods for renamed exports as a diff (applied with `write`). */
  fix: boolean;
  /** With `fix`: write the rewritten files instead of only printing the diff. */
  write: boolean;
  /** Lowest rename confidence (0..1) that `fix` rewrites. */
  fixMinConfidence: number;
  /** Accepted findings; only findings that are not in this file are reported and can fail the run. */
  baseline: string | null;
  /** Record the current findings in `baseline` instead of filtering by it. */
  writeBaseline: boolean;
  /** Config file given with `--config`; otherwise `blast-radius.config.json` is looked up in the project and the working directory. */
  config: string | null;
  noConfig: boolean;
  /** Flags that were given on the command line; they win over the config file. */
  given: ReadonlySet<string>;
  help: boolean;
}

/** Thrown for invalid command lines; the CLI prints the message plus usage and exits with 2. */
export class UsageError extends Error {
  override readonly name = 'UsageError';
}

export const USAGE = [
  'usage: blast-radius <old> <new> [options]',
  '  <old>/<new> are package directories, file: specs or npm specs such as lodash@4.17.20',
  '       blast-radius init [dir] [--workflow] [--force]   scaffold a config file (and the GitHub workflow)',
  '',
  'options:',
  '  --project <dir>       scan this project for call sites of changed symbols',
  '  --format text|md|json|sarif|html|github|junit|codequality|csv|checkstyle  report format (default text)',
  '  --sarif-prefix <dir>  directory of --project relative to the repository root, used in SARIF and github annotation paths',
  '  --out <file>          write the report to a file instead of stdout',
  '  --fail-on <level>     exit with status 1 on breaking or deprecated findings: breaking, deprecated or none',
  '  --fail-on-breaking    same as --fail-on breaking',
  '  --color | --no-color  force or disable ANSI colour (default: auto)',
  '  --offline             only use package versions that are already cached',
  '  --no-types-fallback   do not look for @types/<name> when a package ships no types',
  '  --no-changelog        do not look up release notes that mention changed symbols',
  '  --no-transitive       do not compare dependencies whose types the package exposes to its users',
  '  --no-cache            do not reuse or store the diff of these two versions',
  '  --watch               re-run when a local package or the --project directory changes (needs a local <old> or <new>)',
  '  --fix                 preview a diff that updates your code for renamed exports (needs --project)',
  '  --write               with --fix: apply the changes to your files',
  '  --fix-min-confidence <n>  only rewrite renames detected with at least this confidence, 0 to 1 (default 0.7)',
  '  --baseline <file>     accept the findings listed in this file; only new findings are reported and count for --fail-on',
  '  --write-baseline      with --baseline: record the current findings in the file (needs --project)',
  '  --config <file>       read defaults and ignore rules from this file (default: blast-radius.config.json in --project or the current directory)',
  '  --no-config           do not read a config file',
  '  --max-files <n>       scan at most n project files',
  '  --jobs <n>            analyse up to n monorepo workspaces in parallel (default: spare CPU cores; 1 disables threads)',
  '  -V, --version         print the version and exit',
  '  -h, --help            show this help',
].join('\n');

const isLocalSpec = (spec: string): boolean => parseSpec(spec)?.kind === 'path';

/** Parse `argv` (without the node and script entries). */
export function parseArgs(argv: readonly string[]): CliOptions {
  const o: CliOptions = {
    old: '', new: '', project: null, format: 'text', out: null, sarifPrefix: '',
    failOn: 'none', color: 'auto', offline: false, noTypesFallback: false, maxFiles: null, jobs: null, changelog: true, transitive: true, noCache: false, watch: false, fix: false, write: false, fixMinConfidence: 0.7, baseline: null, writeBaseline: false, config: null, noConfig: false, given: new Set(), help: false,
  };
  const given = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    // Accept both `--flag value` and `--flag=value`.
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined;
    const value = (): string => {
      if (inline !== undefined) return inline;
      const next = argv[i + 1];
      if (next === undefined) throw new UsageError(`${flag} needs a value`);
      i++;
      return next;
    };
    if (arg.startsWith('-')) given.add(flag);
    switch (flag) {
      case '--project': o.project = value(); break;
      case '--format': {
        const f = value();
        if (f !== 'text' && f !== 'md' && f !== 'json' && f !== 'sarif' && f !== 'html' && f !== 'github' && f !== 'junit' && f !== 'codequality' && f !== 'csv' && f !== 'checkstyle') throw new UsageError('--format must be text, md, json, sarif, html, github, junit, codequality, csv or checkstyle');
        o.format = f;
        break;
      }
      case '--out': o.out = value(); break;
      case '--sarif-prefix': o.sarifPrefix = value(); break;
      case '--fail-on': {
        const level = value();
        if (level !== 'none' && level !== 'deprecated' && level !== 'breaking') throw new UsageError('--fail-on must be breaking, deprecated or none');
        o.failOn = level;
        break;
      }
      case '--fail-on-breaking': o.failOn = 'breaking'; break;
      case '--color': o.color = 'always'; break;
      case '--no-color': o.color = 'never'; break;
      case '--offline': o.offline = true; break;
      case '--no-types-fallback': o.noTypesFallback = true; break;
      case '--no-changelog': o.changelog = false; break;
      case '--no-transitive': o.transitive = false; break;
      case '--no-cache': o.noCache = true; break;
      case '--watch': o.watch = true; break;
      case '--fix': o.fix = true; break;
      case '--write': o.write = true; break;
      case '--fix-min-confidence': {
        const raw = value();
        const n = Number(raw);
        if (raw.trim() === '' || !Number.isFinite(n) || n < 0 || n > 1) throw new UsageError('--fix-min-confidence must be a number between 0 and 1');
        o.fixMinConfidence = n;
        break;
      }
      case '--baseline': o.baseline = value(); break;
      case '--write-baseline': o.writeBaseline = true; break;
      case '--config': o.config = value(); break;
      case '--no-config': o.noConfig = true; break;
      case '--max-files': {
        const raw = value();
        const n = Number(raw);
        if (!/^\d+$/.test(raw) || n < 1) throw new UsageError('--max-files must be a positive integer');
        o.maxFiles = n;
        break;
      }
      case '--jobs': {
        const raw = value();
        const n = Number(raw);
        if (!/^\d+$/.test(raw) || n < 1) throw new UsageError('--jobs must be a positive integer');
        o.jobs = n;
        break;
      }
      case '-h':
      case '--help': o.help = true; break;
      default:
        if (arg.startsWith('-') && arg !== '-') throw new UsageError(`unknown option ${flag}`);
        positional.push(arg);
    }
  }
  o.given = given;
  if (o.help) return o;
  if (o.config !== null && o.noConfig) throw new UsageError('--config and --no-config cannot be combined');
  if (positional.length !== 2) throw new UsageError('expected exactly two arguments: <old> <new>');
  [o.old, o.new] = positional as [string, string];
  if (o.write && !o.fix) throw new UsageError('--write only works together with --fix');
  if (o.writeBaseline && !o.baseline) throw new UsageError('--write-baseline needs --baseline <file>');
  if ((o.baseline !== null) && !o.project) throw new UsageError('--baseline needs --project <dir>: baselines accept findings in your code');
  if (o.fix && !o.project) throw new UsageError('--fix needs --project <dir>');
  if (o.fix && o.watch) throw new UsageError('--fix cannot be combined with --watch');
  if (o.watch) {
    if (!isLocalSpec(o.old) && !isLocalSpec(o.new)) throw new UsageError('--watch needs a local package directory as <old> or <new>');
    if (o.out === null && o.format !== 'text' && o.format !== 'md') throw new UsageError('--watch with --format json, sarif or html needs --out so each run replaces the report');
  }
  return o;
}
