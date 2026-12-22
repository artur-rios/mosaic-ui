import { describe, expect, it } from 'vitest';

import { createThemeStore, THEME_PREFERENCE_KEY, type PreferenceStorage } from './theme-store';

function memoryStorage(initial: Record<string, string> = {}): PreferenceStorage & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

describe('theme store', () => {
  it('given no stored preference and a dark system, when created, then follows the system in dark', () => {
    // Act
    const store = createThemeStore({ storage: memoryStorage(), systemPrefersDark: true });

    // Assert
    expect(store.getState()).toMatchObject({ preference: 'system', theme: 'dark' });
  });

  it('given a stored light preference, when created, then is light whatever the system says', () => {
    // Act
    const store = createThemeStore({
      storage: memoryStorage({ [THEME_PREFERENCE_KEY]: 'light' }),
      systemPrefersDark: true,
    });

    // Assert
    expect(store.getState()).toMatchObject({ preference: 'light', theme: 'light' });
  });

  it('given a store, when a preference is chosen, then applies it and remembers it', () => {
    // Arrange
    const storage = memoryStorage();
    const store = createThemeStore({ storage, systemPrefersDark: false });

    // Act
    store.getState().choose('dark');

    // Assert
    expect(store.getState()).toMatchObject({ preference: 'dark', theme: 'dark' });
    expect(storage.values.get(THEME_PREFERENCE_KEY)).toBe('dark');
  });

  it('given the system preference, when the system turns dark, then the theme follows it', () => {
    // Arrange
    const store = createThemeStore({ storage: memoryStorage(), systemPrefersDark: false });

    // Act
    store.getState().systemChanged(true);

    // Assert
    expect(store.getState().theme).toBe('dark');
  });

  it('given a chosen preference, when the system changes, then the theme stays', () => {
    // Arrange
    const store = createThemeStore({ storage: memoryStorage(), systemPrefersDark: false });
    store.getState().choose('light');

    // Act
    store.getState().systemChanged(true);

    // Assert
    expect(store.getState().theme).toBe('light');
  });
});
