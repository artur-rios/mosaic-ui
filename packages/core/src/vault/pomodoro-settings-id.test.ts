import { describe, expect, it } from 'vitest';

import { pomodoroSettingsId } from './pomodoro-settings-id';
import { randomKey } from './vault-crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

describe("the Pomodoro settings' item identifier (UC-49, FR-PO-09)", () => {
  it('given one personal content key, when derived on two devices, then both name the same item', async () => {
    // Arrange
    const key = await randomKey();

    // Act
    const first = await pomodoroSettingsId(key);
    const second = await pomodoroSettingsId(key.slice());

    // Assert
    expect(first).toMatch(UUID);
    expect(second).toBe(first);
  });

  it('given two vaults, when derived, then their settings are two items the server cannot link', async () => {
    // Act
    const one = await pomodoroSettingsId(await randomKey());
    const other = await pomodoroSettingsId(await randomKey());

    // Assert
    expect(other).not.toBe(one);
  });
});
