// Vitest for the whole workspace: one project per package, each running the `*.test.ts` files beside its code
// (the Testing Specification, §3 and §10). `npm test` runs them; `npm run coverage` adds the line coverage gate
// over every package's sources. The CLI's end-to-end suite has its own config (apps/cli/vitest.e2e.config.ts):
// it runs the built executable, so it is not part of these.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: { name: 'core', root: 'packages/core', include: ['src/**/*.test.ts'], environment: 'node' },
      },
      {
        extends: true,
        test: { name: 'cli', root: 'apps/cli', include: ['src/**/*.test.ts'], environment: 'node' },
      },
    ],
    coverage: {
      provider: 'v8',
      // apps/app joins this list with its first code.
      include: ['packages/core/src/**/*.ts', 'apps/cli/src/**/*.ts'],
      exclude: [
        '**/*.test.ts',
        // Declarations only: types and interfaces, nothing that runs.
        '**/*.d.ts',
        // drizzle-kit's output, applied by the record store's tests (the Testing Specification, §3).
        'packages/core/src/storage/migrations/**',
        // The executable's entry point: it only hands process.argv to run(), which the tests call. The CLI's
        // end-to-end suite covers it, through the built executable.
        'apps/cli/src/main.ts',
      ],
      reporter: ['text-summary', 'text', 'html', 'lcov'],
      reportsDirectory: 'coverage',
      thresholds: { lines: 90 },
    },
  },
});
