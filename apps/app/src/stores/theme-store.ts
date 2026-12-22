import { createStore, type StoreApi } from 'zustand/vanilla';

import { parseThemePreference, resolveTheme, type Theme, type ThemePreference } from '../theme/theme';

// The pattern every store of the app follows (Technology Stack Document §3.1: one small store per feature): a
// vanilla Zustand store made by a `create…Store` function from what it depends on, so a test makes one with fakes
// and calls its actions; components read it through `useStore` with the instance the composition root made.

/** Where the preference is kept: localStorage in the app. A display preference only, never a secret. */
export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  /** Forgets a preference: localStorage's; absent where nothing is ever forgotten. */
  removeItem?(key: string): void;
}

export const THEME_PREFERENCE_KEY = 'mosaic.theme';

export interface ThemeState {
  preference: ThemePreference;
  systemPrefersDark: boolean;
  theme: Theme;
  choose: (preference: ThemePreference) => void;
  systemChanged: (prefersDark: boolean) => void;
}

export interface ThemeStoreOptions {
  storage: PreferenceStorage;
  systemPrefersDark: boolean;
}

export function createThemeStore({ storage, systemPrefersDark }: ThemeStoreOptions): StoreApi<ThemeState> {
  const preference = parseThemePreference(storage.getItem(THEME_PREFERENCE_KEY));
  return createStore<ThemeState>()((set, get) => ({
    preference,
    systemPrefersDark,
    theme: resolveTheme(preference, systemPrefersDark),
    choose(chosen) {
      storage.setItem(THEME_PREFERENCE_KEY, chosen);
      set({ preference: chosen, theme: resolveTheme(chosen, get().systemPrefersDark) });
    },
    systemChanged(prefersDark) {
      set({ systemPrefersDark: prefersDark, theme: resolveTheme(get().preference, prefersDark) });
    },
  }));
}
