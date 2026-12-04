import { execFile } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The executable under test: the Linux build, or MOSAIC_CLI_EXECUTABLE. */
export const executable =
  process.env.MOSAIC_CLI_EXECUTABLE ?? join(import.meta.dirname, '..', 'dist', 'linux-x64', 'mosaic');

export async function assertBuilt(): Promise<void> {
  try {
    await access(executable);
  } catch {
    throw new Error(`${executable} is missing: run npm run build:cli first`);
  }
}

export interface MosaicResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  env?: Record<string, string>;
  executable?: string;
  /** What standard input holds; without it, standard input stays open and empty. */
  input?: string;
}

/**
 * Runs the executable with a clean environment: a home of its own, so nothing reaches the user's real data
 * folder, plus the variables a test passes. The session bus is passed on, so a machine with a keychain uses it.
 */
export function mosaic(args: string[], home: string, options: RunOptions = {}): Promise<MosaicResult> {
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: home, ...options.env };
  if (process.env.DBUS_SESSION_BUS_ADDRESS !== undefined) {
    env.DBUS_SESSION_BUS_ADDRESS = process.env.DBUS_SESSION_BUS_ADDRESS;
  }
  return new Promise((resolve) => {
    const child = execFile(
      options.executable ?? executable,
      args,
      { env, timeout: 20_000 },
      (error, stdout, stderr) => {
        const code = (error as { code?: unknown } | null)?.code;
        resolve({ exitCode: typeof code === 'number' ? code : 0, stdout, stderr });
      },
    );
    if (options.input !== undefined) {
      child.stdin?.end(options.input);
    }
  });
}

/** Temporary folders made by a test file, removed after each test. */
export function temporaryFolders() {
  const folders: string[] = [];
  return {
    make: async (): Promise<string> => {
      const folder = await mkdtemp(join(tmpdir(), 'mosaic-cli-e2e-'));
      folders.push(folder);
      return folder;
    },
    removeAll: async (): Promise<void> => {
      for (const folder of folders.splice(0)) {
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}
