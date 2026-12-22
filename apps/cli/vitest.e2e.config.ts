// The CLI's end-to-end suite (the Testing Specification, §8.3 and §10): it runs the built executable, so build it
// first (`npm run build:cli`); `npm run test:cli-e2e` runs it. MOSAIC_CLI_EXECUTABLE names another executable.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'cli-e2e',
    root: import.meta.dirname,
    include: ['e2e/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
  },
});
