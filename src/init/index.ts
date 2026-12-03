// `blast-radius init`: scaffold a configuration file and, optionally, the GitHub workflow that runs the Action on
// dependency bumps. Existing files are never overwritten unless asked to.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { CONFIG_FILE } from '../config/index.js';

export const WORKFLOW_FILE = '.github/workflows/blast-radius.yml';
const SCHEMA_URL = 'https://raw.githubusercontent.com/arinjaysaxena/blast-radius/main/docs/config.schema.json';

export interface InitOptions {
  /** Also write the pull-request workflow (it belongs at the repository root). */
  workflow: boolean;
  /** Overwrite files that already exist. */
  force: boolean;
}

export interface InitResult {
  written: string[];
  /** Files left alone because they exist already. */
  skipped: string[];
}

/** The configuration written by `init`: a strict gate on breaking changes, with tests and generated code left out. */
export function configTemplate(): string {
  const config = {
    $schema: SCHEMA_URL,
    failOn: 'breaking',
    ignore: { files: ['**/*.test.*', '**/*.spec.*', '**/__tests__/**', '**/generated/**'], symbols: [] },
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}

/** The workflow: analyse a pull request only when it touches a lockfile, and comment the result on it. */
export function workflowTemplate(): string {
  return `name: blast-radius
on:
  pull_request:
    paths:
      - package-lock.json
      - pnpm-lock.yaml
      - yarn.lock
permissions:
  contents: read
  pull-requests: write
jobs:
  blast-radius:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: arinjaysaxena/blast-radius@v1
`;
}

/**
 * Write the files below \`root\` (the project directory; the workflow goes to \`repoRoot\`, which is where
 * \`.github\` has to live). Returns paths relative to \`root\` for the report.
 */
export function init(root: string, opts: InitOptions, repoRoot: string = root): InitResult {
  const plan: { file: string; content: string }[] = [{ file: join(root, CONFIG_FILE), content: configTemplate() }];
  if (opts.workflow) plan.push({ file: join(repoRoot, WORKFLOW_FILE), content: workflowTemplate() });
  const result: InitResult = { written: [], skipped: [] };
  for (const { file, content } of plan) {
    const shown = relative(root, file).replaceAll('\\', '/');
    if (existsSync(file) && !opts.force) {
      result.skipped.push(shown);
      continue;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    result.written.push(shown);
  }
  return result;
}
