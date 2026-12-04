// Reports the installed blast-radius version by reading the package.json that ships next to the bundle.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_NAME = 'blast-radius';

/**
 * Walks up from `startDir` to the nearest package.json named `blast-radius` and returns its version.
 * Works the same from `src/cli` (tests), `dist` (the bundle) and an installed package.
 */
export function readVersion(startDir: string = dirname(fileURLToPath(import.meta.url))): string | null {
  let dir = startDir;
  for (;;) {
    const file = join(dir, 'package.json');
    if (existsSync(file)) {
      try {
        const pkg: unknown = JSON.parse(readFileSync(file, 'utf8'));
        if (typeof pkg === 'object' && pkg !== null) {
          const { name, version } = pkg as { name?: unknown; version?: unknown };
          if (name === PACKAGE_NAME && typeof version === 'string') return version;
        }
      } catch {
        // An unreadable package.json is skipped; keep looking in parent directories.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** True when the arguments are exactly a request for the version (`--version` or `-V`). */
export function isVersionRequest(argv: readonly string[]): boolean {
  return argv.length === 1 && (argv[0] === '--version' || argv[0] === '-V');
}
