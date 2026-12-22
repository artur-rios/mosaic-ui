/* eslint-disable @typescript-eslint/only-throw-error --
   The fs plugin rejects with the system's message, a string: so does this stand-in. */
import { lstat, mkdir, open, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';

import type { FsApi, FsFileInfo } from '../tauri-fs-vault-store';

function info(stats: Awaited<ReturnType<typeof lstat>>): FsFileInfo {
  return {
    isFile: stats.isFile(),
    isDirectory: stats.isDirectory(),
    isSymlink: stats.isSymbolicLink(),
    size: Number(stats.size),
    mtime: stats.mtime,
  };
}

/**
 * The Tauri fs plugin's functions, done by Node.js on a real folder: a stand-in for the plugin in tests, failing
 * the way the plugin does (its errors are plain messages).
 */
export function nodeFsApi(): FsApi {
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
  const plain =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await call(...args);
      } catch (error) {
        throw message(error);
      }
    };
  return {
    openRead: plain(async (path: string) => {
      const handle = await open(path, 'r');
      return {
        read: plain(async (buffer: Uint8Array) => {
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
          return bytesRead === 0 ? null : bytesRead;
        }),
        close: plain(() => handle.close()),
      };
    }),
    readFile: plain(async (path: string) => new Uint8Array(await readFile(path))),
    writeFile: plain((path: string, data: Uint8Array) => writeFile(path, data, { flag: 'wx' })),
    mkdir: plain(async (path: string, options: { recursive: boolean }) => {
      await mkdir(path, options);
    }),
    readDir: plain(async (path: string) =>
      (await readdir(path, { withFileTypes: true })).map((entry) => ({
        name: entry.name,
        isFile: entry.isFile(),
        isDirectory: entry.isDirectory(),
        isSymlink: entry.isSymbolicLink(),
      })),
    ),
    lstat: plain(async (path: string) => info(await lstat(path))),
    // As the plugin does without `recursive`: a file, or a folder only when it is empty.
    remove: plain(async (path: string) => {
      await ((await lstat(path)).isDirectory() ? rmdir(path) : rm(path));
    }),
    rename: plain((from: string, to: string) => rename(from, to)),
    exists: async (path: string) => {
      try {
        await lstat(path);
        return true;
      } catch {
        return false;
      }
    },
  };
}
