// Real packages used by the opt-in end-to-end suite (`npm run test:e2e`) and by `npm run bench`.
// Expectations are breaking changes that are documented in each project's own release notes.

export interface BreakingExpectation {
  /** Name of the change as the report prints it (`Option.fullDescription`, `crypto#DEFAULT_ENCODING`). */
  name: string;
  change: 'removed' | 'changed' | 'renamed';
  /** Compatibility rule that must have fired, when the case pins one. */
  rule?: string;
}

export interface E2eCase {
  id: string;
  old: string;
  new: string;
  /** Breaking changes the report must contain. */
  breaking: BreakingExpectation[];
  /** Symbols that must be reported as added. */
  added?: string[];
  /** The report must contain no breaking change at all (the upgrade is type-compatible). */
  compatible?: boolean;
  /** Upper bound for the whole analysis in milliseconds, with a generous margin for slow CI machines. */
  maxMs: number;
}

export const CASES: readonly E2eCase[] = [
  {
    id: 'zod 3 → 4',
    old: 'zod@3.23.8',
    new: 'zod@4.0.0',
    breaking: [
      { name: 'addIssueToContext', change: 'removed', rule: 'symbol-removed' },
      { name: 'AnyZodObject', change: 'removed', rule: 'symbol-removed' },
    ],
    maxMs: 60_000,
  },
  {
    id: 'commander 11 → 12',
    old: 'commander@11.1.0',
    new: 'commander@12.1.0',
    breaking: [{ name: 'Option.fullDescription', change: 'removed', rule: 'member-removed' }],
    maxMs: 30_000,
  },
  {
    id: 'uuid 8 → 9',
    old: 'uuid@8.3.2',
    new: 'uuid@9.0.1',
    breaking: [],
    compatible: true,
    maxMs: 30_000,
  },
  {
    id: 'date-fns 2 → 3',
    old: 'date-fns@2.30.0',
    new: 'date-fns@3.6.0',
    breaking: [{ name: 'daysInWeek', change: 'removed', rule: 'symbol-removed' }],
    added: ['constructFrom'],
    maxMs: 90_000,
  },
  {
    id: '@types/node 18 → 20',
    old: '@types/node@18.19.0',
    new: '@types/node@20.11.0',
    breaking: [{ name: 'crypto#DEFAULT_ENCODING', change: 'removed', rule: 'symbol-removed' }],
    maxMs: 120_000,
  },
  {
    id: 'chalk 4 → 5',
    old: 'chalk@4.1.2',
    new: 'chalk@5.3.0',
    breaking: [
      { name: 'ChalkFunction', change: 'removed', rule: 'symbol-removed' },
      { name: 'export=', change: 'removed', rule: 'symbol-removed' },
    ],
    maxMs: 30_000,
  },
];
