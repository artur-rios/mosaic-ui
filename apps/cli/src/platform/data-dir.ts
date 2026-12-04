import { posix, win32 } from 'node:path';

export interface DataDirEnvironment {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  homedir: string;
}

/** The folder's name: the CLI is a device of its own, so it never shares the desktop app's data (FR-CL-06). */
const FOLDER = 'mosaic-cli';

/**
 * The CLI's data folder: its database, its copy of the vault and, when the user opted in, its key file.
 * `MOSAIC_CLI_DATA_DIR` wins (tests and scripts use it); otherwise `%APPDATA%\mosaic-cli` on Windows and
 * `$XDG_DATA_HOME/mosaic-cli` elsewhere (`~/.local/share/mosaic-cli` when it is unset or not absolute, as the XDG
 * Base Directory specification says).
 */
export function resolveDataDir({ env, platform, homedir }: DataDirEnvironment): string {
  const override = env.MOSAIC_CLI_DATA_DIR;
  if (override !== undefined && override !== '') {
    return override;
  }
  if (platform === 'win32') {
    const appData = env.APPDATA;
    return win32.join(
      appData !== undefined && appData !== '' ? appData : win32.join(homedir, 'AppData', 'Roaming'),
      FOLDER,
    );
  }
  const xdg = env.XDG_DATA_HOME;
  return posix.join(xdg !== undefined && posix.isAbsolute(xdg) ? xdg : posix.join(homedir, '.local', 'share'), FOLDER);
}
