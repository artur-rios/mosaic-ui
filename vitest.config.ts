// Vitest for the whole workspace: one project per package, each running the `*.test.ts` files beside its code
// (the Testing Specification, §3 and §10). `npm test` runs them; `npm run coverage` adds the line coverage gate
// over every package's sources. The CLI's end-to-end suite has its own config (apps/cli/vitest.e2e.config.ts):
// it runs the built executable, so it is not part of these.
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Every project extends this. A test that runs the CLI several times, or renders a screen in jsdom, takes well
    // under a second alone, but more than the 5 s default on a CI host whose CPUs are shared by several checks at
    // once (unrelated tests timed out there, in the app and in the CLI). A failing assertion still fails at once;
    // only a test that hangs waits this long.
    testTimeout: 20_000,
    projects: [
      {
        extends: true,
        test: { name: 'core', root: 'packages/core', include: ['src/**/*.test.ts'], environment: 'node' },
      },
      {
        extends: true,
        test: {
          name: 'cli',
          root: 'apps/cli',
          include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
          environment: 'node',
          // Excalidraw, which `mosaic drawing export` runs (UC-27), imports JSON as only a bundler can: Vite loads it.
          server: { deps: { inline: [/@excalidraw\/excalidraw/u] } },
        },
      },
      {
        // The app's modules, stores and components, in jsdom (the Testing Specification, §3 and §6). A test that
        // needs Node.js's own environment (SQLite in WebAssembly) says so with a `@vitest-environment` comment.
        extends: true,
        plugins: [react()],
        test: {
          name: 'app',
          root: 'apps/app',
          include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
          environment: 'jsdom',
          setupFiles: ['src/test-setup.ts'],
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: [
        'packages/core/src/**/*.ts',
        'apps/cli/src/**/*.ts',
        'apps/app/src/**/*.{ts,tsx}',
        'apps/app/scripts/**/*.ts',
      ],
      exclude: [
        '**/*.test.{ts,tsx}',
        // Declarations only: types and interfaces, nothing that runs.
        '**/*.d.ts',
        // drizzle-kit's output, applied by the record store's tests (the Testing Specification, §3).
        'packages/core/src/storage/migrations/**',
        // The executable's entry point: it only hands process.argv to run(), which the tests call. The CLI's
        // end-to-end suite covers it, through the built executable.
        'apps/cli/src/main.ts',
        // The app's entry point: it composes the platform's services and renders App, which the tests render
        // with fakes. The end-to-end suite covers it, through the built web app.
        'apps/app/src/main.tsx',
      ],
      reporter: ['text-summary', 'text', 'html', 'lcov'],
      reportsDirectory: 'coverage',
      thresholds: { lines: 90 },
    },
  },
});
