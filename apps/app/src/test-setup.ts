// Run before each of the app's test files: React Testing Library unmounts what a test rendered (Vitest's globals
// are off, so it cannot register this itself).
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
});
