// What the CLI's build reads from its environment (Operations & Infrastructure Document §3): public values only,
// fixed into the bundle by Vite at build time. `VITE_MOSAIC_API_URL` is the hosted server's address, the default
// a self-hoster replaces in the settings; a build without it has no default server.

export interface BuildConfig {
  serverUrl: string | null;
}

export function readBuildConfig(env: { VITE_MOSAIC_API_URL?: string }): BuildConfig {
  const serverUrl = env.VITE_MOSAIC_API_URL?.trim() ?? '';
  return { serverUrl: serverUrl === '' ? null : serverUrl };
}

export const buildConfig: BuildConfig = readBuildConfig(import.meta.env);
