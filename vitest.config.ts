import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
    // Spawning processes in parallel is slow on small CI machines.
    maxWorkers: 4,
    // The suite must behave the same when it is run through QuietRun itself.
    env: { QUIETRUN_RUN_ID: '', NO_COLOR: '1' },
  },
});
