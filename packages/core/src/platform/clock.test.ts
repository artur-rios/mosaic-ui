import { describe, expect, it } from 'vitest';

import { systemClock } from './clock';

describe('systemClock', () => {
  it('given the system time, when asked for now, then answers it', () => {
    // Arrange
    const before = Date.now();

    // Act
    const now = systemClock.now().getTime();

    // Assert
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });
});
