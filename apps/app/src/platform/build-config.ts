// What the app's build reads from its environment (Operations & Infrastructure Document §3): public values only,
// fixed into the bundle by Vite at build time. `VITE_MOSAIC_API_URL` is the hosted server's address, the default a
// self-hoster replaces in the settings; the sign-in values are read by the use cases that sign in to Google,
// Dropbox and OneDrive. A value left empty is null: the build has none.

export interface BuildConfig {
  serverUrl: string | null;
  googleClientId: string | null;
  dropboxAppKey: string | null;
  microsoftClientId: string | null;
}

export interface BuildEnv {
  VITE_MOSAIC_API_URL?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
  VITE_DROPBOX_APP_KEY?: string;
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
    dropboxAppKey: value(env.VITE_DROPBOX_APP_KEY),
    microsoftClientId: value(env.VITE_MICROSOFT_CLIENT_ID),
  };
}

export const buildConfig: BuildConfig = readBuildConfig(import.meta.env);
