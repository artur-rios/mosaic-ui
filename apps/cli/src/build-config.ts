// What the CLI's build reads from its environment (Operations & Infrastructure Document §3): public values only,
// fixed into the bundle by Vite at build time. `VITE_MOSAIC_API_URL` is the hosted server's address, the default
// a self-hoster replaces in the settings; a build without it has no default server. `VITE_GOOGLE_DESKTOP_CLIENT_ID`
// and `VITE_GOOGLE_DESKTOP_CLIENT_SECRET` are Google's desktop client, the desktop apps' too, which `sign-in --google`
// signs in with (UC-03): Google issues that secret to installed apps without treating it as one. A build without
// both cannot sign in with Google.

/** Google's desktop OAuth client. */
export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

export interface BuildConfig {
  serverUrl: string | null;
  googleClient: GoogleClient | null;
}

export interface BuildEnvironment {
  VITE_MOSAIC_API_URL?: string;
  VITE_GOOGLE_DESKTOP_CLIENT_ID?: string;
  VITE_GOOGLE_DESKTOP_CLIENT_SECRET?: string;
}

export function readBuildConfig(env: BuildEnvironment): BuildConfig {
  const serverUrl = env.VITE_MOSAIC_API_URL?.trim() ?? '';
  const clientId = env.VITE_GOOGLE_DESKTOP_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.VITE_GOOGLE_DESKTOP_CLIENT_SECRET?.trim() ?? '';
  return {
    serverUrl: serverUrl === '' ? null : serverUrl,
    googleClient: clientId === '' || clientSecret === '' ? null : { clientId, clientSecret },
  };
}

export const buildConfig: BuildConfig = readBuildConfig(import.meta.env);
