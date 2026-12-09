import { describe, expect, it } from 'vitest';

import { nextOccurrenceId } from './occurrence-ids';
import { randomKey } from './vault-crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

const COMPLETED = '0192a7c4-5b3e-7d10-9a2b-3c4d5e6f7a8b';

describe("a repeating task's next occurrence's identifier (UC-36 AF-01, FR-TK-15)", () => {
  it('given one content key and one completed occurrence, when derived on two devices, then both name the same item', async () => {
    // Arrange
    const key = await randomKey();

    // Act
    const first = await nextOccurrenceId(key, COMPLETED);
    const second = await nextOccurrenceId(key.slice(), COMPLETED.toUpperCase());

    // Assert
    expect(first).toMatch(UUID);
    expect(second).toBe(first);
    expect(first).not.toBe(COMPLETED);
  });

  it('given two completed occurrences, when derived, then their next occurrences are two items', async () => {
    // Arrange
    const key = await randomKey();

    // Act
    const one = await nextOccurrenceId(key, COMPLETED);
    const other = await nextOccurrenceId(key, '0192a7c4-5b3e-7d10-9a2b-3c4d5e6f7a8c');

    // Assert
    expect(other).not.toBe(one);
  });

  it('given another content key, when derived, then the identifier tells nothing the server could link', async () => {
    // Act
    const one = await nextOccurrenceId(await randomKey(), COMPLETED);
    const other = await nextOccurrenceId(await randomKey(), COMPLETED);

    // Assert
    expect(other).not.toBe(one);
  });
});
