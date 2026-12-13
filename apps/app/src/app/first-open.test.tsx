import type { Keeping } from '@mosaic/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import type { PreferenceStorage } from '../stores/theme-store';
import { askWhereToKeep, pathAfterAnswer } from './first-open';

function preferences(): PreferenceStorage & { values: Map<string, string> } {
  const values = new Map<string, string>([['mosaic.theme', 'dark']]);
  return { values, getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

describe('askWhereToKeep (UC-54)', () => {
  it('given a new device, when the question is answered, then the answer is kept and given, in the theme chosen', async () => {
    // Arrange
    const prefs = preferences();
    const user = userEvent.setup();
    const answered = askWhereToKeep({
      platform: { kind: 'web' },
      buildConfig: { serverUrl: 'https://mosaic-api.example.com' },
      preferences: prefs,
      systemPrefersDark: false,
      render: (node) => render(node),
      checkServer: (url) => Promise.resolve({ outcome: 'mosaic', url, version: '1.0.0' }),
    });

    // Act
    await user.click(await screen.findByRole('radio', { name: 'A Mosaic server' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Assert
    expect(await answered).toEqual({
      keeping: { kind: 'server', url: 'https://mosaic-api.example.com' },
      remoteContents: null,
    });
    expect(JSON.parse(prefs.values.get('mosaic.keeping') ?? 'null')).toEqual({
      kind: 'server',
      url: 'https://mosaic-api.example.com',
    });
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});

describe('pathAfterAnswer', () => {
  const server: Keeping = { kind: 'server', url: 'https://mosaic-api.example.com' };
  const device: Keeping = { kind: 'device' };
  const folder: Keeping = { kind: 'folder', path: '/home/ada/Sync' };

  it.each([
    [server, '/', '/sign-in'],
    [server, '/invitation?code=ABC', '/invitation?code=ABC'],
    [server, '/reset-password?token=t', '/reset-password?token=t'],
    [device, '/', '/'],
    [device, '/projects', '/projects'],
  ])('given %j opened at %s, when answered, then opens at %s', (keeping, opened, expected) => {
    // Act + Assert
    expect(pathAfterAnswer(keeping, opened)).toBe(expected);
  });

  it.each([
    ['empty', '/', '/vault/new'],
    ['vault', '/', '/vault/unlock'],
    ['vault', '/projects', '/projects'],
  ] as const)(
    'given a folder holding %s opened at %s, when answered, then opens at %s (UC-56)',
    (contents, opened, expected) => {
      // Act + Assert
      expect(pathAfterAnswer(folder, opened, contents)).toBe(expected);
    },
  );
});
