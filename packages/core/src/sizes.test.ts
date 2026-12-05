import { describe, expect, it } from 'vitest';

import { formatBytes } from './sizes';

describe('formatBytes', () => {
  it.each([
    [0, '0 bytes'],
    [1023, '1023 bytes'],
    [1536, '1.5 KB'],
    [52_428_800, '50 MB'],
    [10_737_418_240, '10 GB'],
    [2 ** 50, '1024 TB'],
  ])('given %d bytes, when formatted, then it reads %s', (bytes, text) => {
    // Act
    const shown = formatBytes(bytes);

    // Assert
    expect(shown).toBe(text);
  });
});
