import { EventEmitter } from 'node:events';
import type { spawn } from 'node:child_process';

import { describe, expect, it, vi } from 'vitest';

import { openInBrowser } from './open-url';

const URL = 'https://mosaic.example.com/checkout?_ptxn=txn_01hv8wptq8987qeep44cyrewp9';

function starting(outcome: 'spawn' | 'error') {
  const calls: { command: string; args: readonly string[] }[] = [];
  const start = vi.fn((command: string, args: readonly string[]) => {
    calls.push({ command, args });
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    queueMicrotask(() => child.emit(outcome, new Error('ENOENT')));
    return child;
  }) as unknown as typeof spawn;
  return { start, calls };
}

describe('openInBrowser', () => {
  it.each<[NodeJS.Platform, string, string[]]>([
    ['linux', 'xdg-open', [URL]],
    ['win32', 'rundll32', ['url.dll,FileProtocolHandler', URL]],
  ])(
    'given %s, when an address is opened, then the system browser is started with it as one argument',
    async (platform, command, args) => {
      // Arrange
      const { start, calls } = starting('spawn');

      // Act
      const opened = await openInBrowser(URL, platform, start);

      // Assert
      expect(opened).toBe(true);
      expect(calls).toEqual([{ command, args }]);
    },
  );

  it('given no browser opener on the system, when an address is opened, then it says none could be started', async () => {
    // Arrange
    const { start } = starting('error');

    // Act
    const opened = await openInBrowser(URL, 'linux', start);

    // Assert
    expect(opened).toBe(false);
  });
});
