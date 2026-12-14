import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20_000,
    // Workflow tests share one process-wide config/db; keep files isolated.
    pool: 'forks',
  },
});
