// Run before each of the app's test files: React Testing Library unmounts what a test rendered (Vitest's globals
// are off, so it cannot register this itself).
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
});

// jsdom lays nothing out, so it has no client rectangles for a text range; CodeMirror measures them to scroll the
// cursor into view. An empty list stands for "nothing to measure".
const range = Range.prototype as Partial<Record<'getClientRects' | 'getBoundingClientRect', unknown>>;
range.getClientRects ??= () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
range.getBoundingClientRect ??= () => new DOMRect();
