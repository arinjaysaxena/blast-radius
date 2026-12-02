import type { CaseStudy } from './cases.js';

/** Case studies built from the fixtures checked into the repository, so the site needs no network. */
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
];
