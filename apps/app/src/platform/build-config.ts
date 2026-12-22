import { dropboxTestApi } from '@mosaic/core';

// What the app's build reads from its environment (Operations & Infrastructure Document §3): public values only,
// fixed into the bundle by Vite at build time. `VITE_MOSAIC_API_URL` is the hosted server's address, the default a
// self-hoster replaces in the settings; the sign-in values are read by the use cases that sign in to Google,
// Dropbox and OneDrive. `VITE_GOOGLE_CLIENT_ID` is Google's web client (the web version's, and the Android app's server
// client); `VITE_GOOGLE_DESKTOP_CLIENT_ID` and `VITE_GOOGLE_DESKTOP_CLIENT_SECRET` are its desktop client, for the
// Windows and Linux apps. Google issues that secret to installed apps without treating it as one: anyone can read it
// in the app, and it proves nothing. A value left empty is null: the build has none, and a sign-in that needs it is
// not offered.
//
// `VITE_DROPBOX_TEST_API_URL` is for test builds only: the end-to-end suite builds the app with its local fake of Dropbox's
// API, honoured only when it is an http address of this computer (dropboxTestApi), so that a release build, which never
// sets it, always reaches Dropbox itself and never sends its tokens anywhere else.

export interface BuildConfig {
  serverUrl: string | null;
  googleClientId: string | null;
  googleDesktopClientId: string | null;
  googleDesktopClientSecret: string | null;
  dropboxAppKey: string | null;
  /** A test build's fake Dropbox (VITE_DROPBOX_TEST_API_URL); null in every other build. */
  dropboxTestApiUrl: string | null;
  microsoftClientId: string | null;
}

export interface BuildEnv {
  VITE_MOSAIC_API_URL?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
  VITE_GOOGLE_DESKTOP_CLIENT_ID?: string;
  VITE_GOOGLE_DESKTOP_CLIENT_SECRET?: string;
  VITE_DROPBOX_APP_KEY?: string;
  VITE_DROPBOX_TEST_API_URL?: string;
  VITE_MICROSOFT_CLIENT_ID?: string;
}

function value(raw: string | undefined): string | null {
  const trimmed = raw?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

export function readBuildConfig(env: BuildEnv): BuildConfig {
  return {
    serverUrl: value(env.VITE_MOSAIC_API_URL),
    googleClientId: value(env.VITE_GOOGLE_CLIENT_ID),
    googleDesktopClientId: value(env.VITE_GOOGLE_DESKTOP_CLIENT_ID),
    googleDesktopClientSecret: value(env.VITE_GOOGLE_DESKTOP_CLIENT_SECRET),
    dropboxAppKey: value(env.VITE_DROPBOX_APP_KEY),
    dropboxTestApiUrl: dropboxTestApi(env.VITE_DROPBOX_TEST_API_URL),
    microsoftClientId: value(env.VITE_MICROSOFT_CLIENT_ID),
  };
}

export const buildConfig: BuildConfig = readBuildConfig(import.meta.env);
