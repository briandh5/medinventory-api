import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['./tests/globalSetup.js'],
    setupFiles: ['./tests/env.js'],
    fileParallelism: false, // test files share one Postgres database
    testTimeout: 15_000,
  },
});
