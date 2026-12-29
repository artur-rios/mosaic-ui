import { describe, expect, it } from 'vitest';

import { applyTheme, parseThemePreference, resolveTheme } from './theme';

describe('resolveTheme', () => {
  it.each([
    ['light', false, 'light'],
    ['light', true, 'light'],
    ['dark', false, 'dark'],
    ['system', true, 'dark'],
    ['system', false, 'light'],
  ] as const)(
    'given the preference %s and a dark system %s, when resolved, then answers %s',
    (preference, dark, theme) => {
      // Act
      const resolved = resolveTheme(preference, dark);

      // Assert
      expect(resolved).toBe(theme);
    },
  );
});

describe('parseThemePreference', () => {
  it('given a stored preference, when parsed, then answers it', () => {
    // Act
    const preference = parseThemePreference('dark');

    // Assert
    expect(preference).toBe('dark');
  });

  it('given nothing or something unknown, when parsed, then answers system', () => {
    // Act
    const missing = parseThemePreference(null);
    const unknown = parseThemePreference('sepia');

    // Assert
    expect(missing).toBe('system');
    expect(unknown).toBe('system');
  });
});

describe('applyTheme', () => {
  it('given a theme, when applied, then the document carries it and its color scheme', () => {
    // Arrange
    const root = document.createElement('html');

    // Act
    applyTheme('dark', root);

    // Assert
    expect(root.dataset.theme).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
  });
});
