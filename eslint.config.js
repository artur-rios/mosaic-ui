// ESLint's flat config for the whole workspace: typescript-eslint's strict, type-aware rules on the TypeScript
// sources, and eslint-config-prettier last, so that formatting is Prettier's alone (`npm run lint` runs
// `prettier --check` after ESLint).
import eslint from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  {
    ignores: [
      '**/node_modules/',
      '**/dist/',
      '**/coverage/',
      'apps/cli/.cache/',
      // Tauri's and Gradle's output, and Playwright's.
      'apps/app/src-tauri/target/',
      'apps/app/src-tauri/gen/',
      'apps/app/src-tauri/plugins/*/android/build/',
      'apps/app/src-tauri/plugins/*/android/.tauri/',
      'apps/app/e2e/.build/',
      'test-results/',
      'playwright-report/',
      // drizzle-kit's output.
      'packages/core/src/storage/migrations/',
    ],
  },
  eslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    // The core runs in browsers and web views too: only its Node.js entry, its test doubles and its tests may
    // reach Node.js's own modules.
    files: ['packages/core/src/**/*.ts'],
    ignores: ['packages/core/src/node/**', 'packages/core/src/testing/**', '**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['node:*'], message: 'The core runs in browsers too: Node.js code goes in src/node.' }] },
      ],
    },
  },
  {
    files: ['apps/app/src/**/*.tsx'],
    extends: [reactHooks.configs.flat['recommended-latest']],
  },
  {
    // The app runs in web views and browsers: Node.js's own modules are for its tests alone.
    files: ['apps/app/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', 'apps/app/src/**/testing/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['node:*'], message: 'The app runs in browsers and web views: no Node.js modules.' }] },
      ],
    },
  },
  {
    files: ['**/*.js'],
    languageOptions: { globals: globals.node },
  },
  prettier,
);
