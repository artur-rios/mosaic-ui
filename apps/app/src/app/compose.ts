import type { AppServices } from '../platform/services';
import { createHomeStore } from '../stores/home-store';
import { createThemeStore, type PreferenceStorage } from '../stores/theme-store';
import type { AppContextValue } from './context';

/** What the stores read from the browser at start. */
export interface BrowserEnvironment {
  storage: PreferenceStorage;
  systemPrefersDark: boolean;
}

/** Makes the app's stores from its services: the React side of the composition root. */
export function createAppContext(services: AppServices, environment: BrowserEnvironment): AppContextValue {
  const { server } = services;
  return {
    version: services.version,
    stores: {
      theme: createThemeStore(environment),
      home: createHomeStore({
        serverUrl: services.serverUrl,
        // A refused address fails the check, as an unreachable server does, rather than the app's start.
        aboutServer: server === null ? null : () => Promise.resolve().then(() => server().about()),
      }),
    },
  };
}
