import type { CaseStudy } from './cases.js';

/**
 * Case studies. Those without `registry` use fixtures checked into the repository and need no network; the `registry` ones
 * analyse real npm releases and are built only with `npm run docs:build -- --registry`.
 */
export const STUDIES: CaseStudy[] = [
  {
    id: 'kit-major-upgrade',
    title: 'A major upgrade of a utility library',
    summary:
      'Nineteen breaking API changes and sixteen affected call sites in one small application: removed exports, a rename, narrowed parameters, a widened return type and a deprecation.',
    old: 'test/fixtures/packages/kit/1.0.0',
    new: 'test/fixtures/packages/kit/2.0.0',
    project: 'test/fixtures/projects/ts-app',
    intro: `\`kit\` is a fixture package whose declarations reproduce the breaking-change patterns that major releases usually contain. \`ts-app\` is a small TypeScript application that uses most of them. Run blast-radius on the two versions with the application as the project; nothing is installed:`,
    takeaways: `## What to notice

- **Renames are detected, not just removals.** \`fetchUser\` disappeared and \`fetchUsers\` appeared with a similar signature, so the report says *renamed to "fetchUsers"* with a confidence instead of a bare removal. That is what \`--fix\` rewrites automatically.
- **Two engines, one report.** Findings with a \`type error TS…\` tag were proven by compiling the application against the new version; the others come from comparing the two public APIs with the type checker. Some changes (\`narrowed\`'s parameter type, for instance) show up structurally on the import and as a compiler error on the call that now fails.
- **Compatible changes stay quiet.** \`fine\` gained an optional parameter, which is not breaking, so no call site of it is reported.
- **Deprecations are warnings.** \`soonDeprecated\` still works; it is listed as \`DEPRECATED\` with the message from its \`@deprecated\` tag and does not count as breaking.

Run the same command with \`--format md\` to get the collapsible Markdown the GitHub Action posts on a pull request, or \`--format sarif\` for code-scanning annotations.`,
  },
  {
    id: 'preview-the-codemod',
    title: 'Previewing the fix for a renamed export',
    summary: 'The same upgrade with `--fix`: blast-radius prints the diff that updates the import and every use of the renamed function, and changes nothing until you add `--write`.',
    old: 'test/fixtures/packages/kit/1.0.0',
    new: 'test/fixtures/packages/kit/2.0.0',
    project: 'test/fixtures/projects/ts-app',
    args: ['--fix'],
    intro: `Adding \`--fix\` to the previous run keeps the full report and appends a unified diff for the changes that can be made mechanically. The report is identical; the last lines are new:`,
    takeaways: `## What to notice

- **Only safe edits are proposed.** The diff renames \`fetchUser\` in the import and at its call site. The removed exports, the narrowed parameter and the widened return type need a human decision, so they are left alone and remain in the report above.
- **It is a dry run.** The final line says how many edits it would make; re-run with \`--write\` to apply them. A file that changed since it was planned is skipped rather than overwritten.
- **A confidence threshold guards the rewrite.** Renames detected with less than \`--fix-min-confidence\` (default 0.7) are listed as skipped instead of rewritten; the rename here scored 0.72.`,
  },
  {
    id: 'monorepo-workspaces',
    title: 'One upgrade across a pnpm monorepo',
    summary: 'Two workspaces depend on the package but only one uses the symbols that changed: findings carry repository-relative paths and the quiet workspace adds no noise.',
    old: 'test/fixtures/packages/kit/1.0.0',
    new: 'test/fixtures/packages/kit/2.0.0',
    project: 'test/fixtures/projects/pnpm-monorepo',
    args: ['--jobs', '1'],
    intro: `The project here is a pnpm workspace with two packages, \`@mono/app\` and \`@mono/web\`, that both depend on \`kit\`. Point \`--project\` at the workspace root: blast-radius discovers the workspaces from \`pnpm-workspace.yaml\` (or the \`workspaces\` field for npm and yarn) and analyses every one that depends on the package. \`--jobs 1\` keeps this run on a single thread; by default workspaces are analysed in parallel.`,
    takeaways: `## What to notice

- **Paths are relative to the repository root**, so \`packages/app/src/index.ts\` is the same path you see in the pull request and in SARIF annotations.
- **Only affected workspaces appear.** \`@mono/web\` depends on \`kit\` but calls nothing that changed, so it contributes no findings.
- **Value changes are caught without a type error.** \`Mode.Slow\` changed from 2 to 3; it still compiles, so only the structural engine reports it, which is exactly the kind of break that tests tend to miss.`,
  },
  {
    id: 'commander-11-to-12',
    title: 'commander 11 → 12 in a small CLI',
    registry: true,
    summary: 'A real upgrade of a popular package: two of its four breaking changes reach this program, one flagged by the structural diff and one proven by the compiler.',
    old: 'commander@11.1.0',
    new: 'commander@12.1.0',
    project: 'test/fixtures/projects/commander-cli',
    intro: `The exact versions come from the npm registry (\`commander@11.1.0\` and \`commander@12.1.0\`), downloaded, integrity-checked and cached. \`commander-cli\` is a ten-line program that declares a help command and calls \`Option.fullDescription()\`:`,
    takeaways: `## What to notice

- **Four breaking changes, two that matter here.** The package's public API changed in four places (the CommonJS and ESM entry points each expose \`Command.addHelpCommand\` and \`Option.fullDescription\`), but a program only needs to care about the ones it calls.
- **A removed member is proven by the compiler.** \`fullDescription\` no longer exists, and type-checking the program against the new version fails with \`TS2551\`, which is what the *confirmed* tag means.
- **A narrowed overload is reported with its migration hint.** \`addHelpCommand\` still exists but no longer accepts the old argument shapes. The report carries the \`@deprecated\` note from the new declarations ("since v12, instead use helpCommand") because it is the fastest way to the fix.`,
  },
  {
    id: 'chalk-4-to-5',
    title: 'chalk 4 → 5 and the move to ESM',
    registry: true,
    summary: 'Seven breaking changes in a package whose major release rewrote how it is exported: types that became values, a class-like export that disappeared and a removed named type.',
    old: 'chalk@4.1.2',
    new: 'chalk@5.3.0',
    project: 'test/fixtures/projects/chalk-app',
    intro: `chalk 5 moved to ESM-only and replaced its \`export =\` declaration with named exports. The program under analysis uses the \`Instance\` constructor and the \`Level\` and \`Options\` types from version 4:`,
    takeaways: `## What to notice

- **Declaration-level breaks are visible without a project.** \`export=\` disappearing, \`ChalkFunction\` and \`Instance\` being removed and \`Chalk\` changing from an interface to a variable all show up in the API summary before any code is considered.
- **The call-site view is shorter and sharper.** Of the seven breaking changes, the program touches \`Level\` and \`Instance\`; the compiler confirms both with \`TS2614\` and \`TS2339\`. \`Options.level\` becoming read-only is real but harmless here, because the program only sets it in an object literal, so it is correctly not reported against the program.
- **Findings without a type error are still reported.** The last finding, the \`Level\` annotation on line 5, has no compiler error of its own (the first import error already poisons the type) but is a use of the removed export, so the structural engine reports it.`,
  },
];
