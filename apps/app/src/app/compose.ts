import type { DeviceSession } from '@mosaic/core';

import { describeDevice } from '../platform/device';
import type { AppServices } from '../platform/services';
import { createGoogleSignInStore } from '../stores/google-sign-in-store';
import { createHomeStore } from '../stores/home-store';
import { createPasswordResetStore } from '../stores/password-reset-store';
import { createRegistrationStore } from '../stores/registration-store';
import { createSessionStore } from '../stores/session-store';
import { createSignInStore } from '../stores/sign-in-store';
import { createThemeStore, type PreferenceStorage } from '../stores/theme-store';
import { createUpdateStore } from '../stores/update-store';
import type { AppContextValue } from './context';

/** What the stores read from the browser at start. */
export interface BrowserEnvironment {
  storage: PreferenceStorage;
  systemPrefersDark: boolean;
  /** The browser's or web view's user agent, which names the device for the device list. */
  userAgent?: string;
}

/** Makes the app's stores from its services: the React side of the composition root. */
export function createAppContext(services: AppServices, environment: BrowserEnvironment): AppContextValue {
  const { server } = services;
  const home = createHomeStore({
    serverUrl: services.serverUrl,
    // A refused address fails the check, as an unreachable server does, rather than the app's start.
    aboutServer: server === null ? null : () => Promise.resolve().then(() => server().about()),
    openRecordStore: services.recordStore,
  });
  // The database is opened and migrated at start (IR-13), before any screen needs it.
  void home.getState().openLocalData();
  // The installed apps look for a newer signed release once at start (IR-17).
  const update = createUpdateStore(services.updater);
  void update.getState().check();
  const device = describeDevice(services.platform, environment.userAgent ?? '');
  // A renewal that finds the session ended (UC-05 AF-01, AF-02) asks to sign in again; signing in resumes it.
  const session = createSessionStore();
  services.onSessionEnded(() => {
    session.getState().end();
  });
  const saveSession = async (signedIn: DeviceSession) => {
    await (await services.deviceSessions()).save(signedIn);
    session.getState().resume();
  };
  const registration = createRegistrationStore({
    // A refused address throws from accounts() and fails the check, as an unreachable server does.
    accounts: services.accounts,
    deviceKeys: services.deviceKeys,
    saveSession,
    device,
  });
  // A refused address throws from accounts() and reads as sign-in unavailable, as an unreachable server does.
  const signIn = createSignInStore({
    accounts: services.accounts,
    deviceKeys: services.deviceKeys,
    saveSession,
    device,
  });
  // A new Google token for each attempt, sent once (UC-03); offered only where the build names a Google client.
  const googleSignIn = createGoogleSignInStore({
    identity: services.googleIdentity,
    accounts: services.accounts,
    deviceKeys: services.deviceKeys,
    saveSession,
    device,
  });
  // A forgotten password is reset through the server (UC-04); the vault and its passphrase stay as they are.
  const passwordReset = createPasswordResetStore({ accounts: services.accounts });
  return {
    version: services.version,
    stores: {
      theme: createThemeStore(environment),
      home,
      update,
      registration,
      signIn,
      googleSignIn,
      passwordReset,
      session,
    },
  };
}
