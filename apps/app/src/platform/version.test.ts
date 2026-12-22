// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

import { version } from './version';

describe('version', () => {
  it("given the app's package, when its version is read, then matches the workspace's release version", async () => {
    // Arrange
    const root = JSON.parse(await readFile(new URL('../../../../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };

    // Act
    const appVersion = version;

    // Assert
    expect(appVersion).toBe(root.version);
    expect(appVersion).toMatch(/^\d+\.\d+\.\d+$/u);
  });
});
