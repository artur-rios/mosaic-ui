import { dropboxTestApi } from '@mosaic/core';

// What the CLI's build reads from its environment (Operations & Infrastructure Document §3): public values only,
// fixed into the bundle by Vite at build time. `VITE_MOSAIC_API_URL` is the hosted server's address, the default
// a self-hoster replaces in the settings; a build without it has no default server. `VITE_GOOGLE_DESKTOP_CLIENT_ID`
// and `VITE_GOOGLE_DESKTOP_CLIENT_SECRET` are Google's desktop client, the desktop apps' too, which `sign-in --google`
// signs in with (UC-03): Google issues that secret to installed apps without treating it as one. A build without
// both cannot sign in with Google. `VITE_DROPBOX_APP_KEY` is Mosaic's Dropbox app (UC-57), the app's too: a build without it
// has Dropbox as not configured. `VITE_DROPBOX_TEST_API_URL` is for test builds only, the end-to-end suite's local fake of
// Dropbox's API, honoured only when it is an http address of this computer (dropboxTestApi).

/** Google's desktop OAuth client. */
export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

export interface BuildConfig {
  serverUrl: string | null;
  googleClient: GoogleClient | null;
  /** Mosaic's Dropbox app key; null when the build names none. */
  dropboxAppKey: string | null;
  /** A test build's fake Dropbox; null in every other build. */
  dropboxTestApiUrl: string | null;
}

export interface BuildEnvironment {
  VITE_MOSAIC_API_URL?: string;
  VITE_GOOGLE_DESKTOP_CLIENT_ID?: string;
  VITE_GOOGLE_DESKTOP_CLIENT_SECRET?: string;
  VITE_DROPBOX_APP_KEY?: string;
  VITE_DROPBOX_TEST_API_URL?: string;
}

export function readBuildConfig(env: BuildEnvironment): BuildConfig {
  const serverUrl = env.VITE_MOSAIC_API_URL?.trim() ?? '';
  const clientId = env.VITE_GOOGLE_DESKTOP_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.VITE_GOOGLE_DESKTOP_CLIENT_SECRET?.trim() ?? '';
  const dropboxAppKey = env.VITE_DROPBOX_APP_KEY?.trim() ?? '';
  return {
    serverUrl: serverUrl === '' ? null : serverUrl,
    googleClient: clientId === '' || clientSecret === '' ? null : { clientId, clientSecret },
    dropboxAppKey: dropboxAppKey === '' ? null : dropboxAppKey,
    dropboxTestApiUrl: dropboxTestApi(env.VITE_DROPBOX_TEST_API_URL),
  };
}

export const buildConfig: BuildConfig = readBuildConfig(import.meta.env);
