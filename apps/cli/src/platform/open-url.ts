import { spawn } from 'node:child_process';

/**
 * Opens `url` in the system's browser without waiting for it (UC-72 step 3): `xdg-open` on Linux, Windows' URL handler
 * through `rundll32`. The address is one argument of its own, never read by a shell. Answers whether a browser could be
 * started; the caller prints the address either way.
 */
export function openInBrowser(url: string, platform: NodeJS.Platform, start: typeof spawn = spawn): Promise<boolean> {
  const [command, args] =
    platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  return new Promise((resolve) => {
    try {
      const child = start(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', () => {
        resolve(false);
      });
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}
