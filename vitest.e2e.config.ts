import { defineConfig } from 'vitest/config';

// Opt-in suite against real npm packages: needs network access and a few minutes on a cold cache.
export default defineConfig({
  test: {
    include: ['test/e2e/**/*.e2e.test.ts'],
    environment: 'node',
    testTimeout: 180_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
