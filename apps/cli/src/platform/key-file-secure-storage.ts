import { randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { SecureStorage } from '@mosaic/core';

import { KeyFileInsecureError, SecureStorageUnavailableError } from './errors';

// Where there is no system keychain (a headless server, a container) and the user opted in, the CLI keeps its
// secrets in a key file private to its user (FR-CL-07): created with mode 600 in a folder of mode 700, and refused
// whenever another user could read or change it, or it is a link to somewhere else. It is weaker than a keychain:
// anyone who can act as the user, or read the disk, reads it. On Windows the file's access comes from the user's
// profile folder; POSIX modes do not apply there and are not checked.

const FORMAT = 1;
const UNREADABLE = 'The key file cannot be read.';

interface KeyFile {
  format: number;
  secrets: Record<string, string>;
}

export interface KeyFileOptions {
  platform?: NodeJS.Platform;
  /** The user who must own the file (the current user by default). */
  uid?: number;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function parse(text: string): Record<string, string> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new SecureStorageUnavailableError(UNREADABLE, { cause: error });
  }
  const file = value as Partial<KeyFile> | null;
  const secrets = file?.secrets;
  if (
    file?.format !== FORMAT ||
    typeof secrets !== 'object' ||
    Object.values(secrets).some((secret) => typeof secret !== 'string')
  ) {
    throw new SecureStorageUnavailableError(UNREADABLE);
  }
  return { ...secrets };
}

export class KeyFileSecureStorage implements SecureStorage {
  private constructor(
    private readonly path: string,
    private readonly platform: NodeJS.Platform,
    private readonly uid: number | undefined,
  ) {}

  /** The key file at `path` (made at the first secret stored), refusing one that exists and is not private. */
  static async open(path: string, options: KeyFileOptions = {}): Promise<KeyFileSecureStorage> {
    const storage = new KeyFileSecureStorage(
      path,
      options.platform ?? process.platform,
      options.uid ?? process.getuid?.(),
    );
    await storage.read();
    return storage;
  }

  async get(name: string): Promise<string | null> {
    return (await this.read())[name] ?? null;
  }

  async set(name: string, secret: string): Promise<void> {
    const secrets = await this.read();
    secrets[name] = secret;
    await this.write(secrets);
  }

  async delete(name: string): Promise<boolean> {
    const secrets = await this.read();
    if (!(name in secrets)) {
      return false;
    }
    await this.write(Object.fromEntries(Object.entries(secrets).filter(([key]) => key !== name)));
    return true;
  }

  /** The file's secrets (none when there is no file yet), after checking that it is private. */
  private async read(): Promise<Record<string, string>> {
    let stats;
    try {
      stats = await lstat(this.path);
    } catch (error) {
      if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') {
        return {};
      }
      throw new SecureStorageUnavailableError(UNREADABLE, { cause: error });
    }
    const posix = this.platform !== 'win32';
    const shared = posix && ((stats.mode & 0o077) !== 0 || (this.uid !== undefined && stats.uid !== this.uid));
    if (!stats.isFile() || shared) {
      throw new KeyFileInsecureError(this.path);
    }
    return parse(await readFile(this.path, 'utf8'));
  }

  /** Replaces the file whole: a private temporary file beside it takes its place in one rename. */
  private async write(secrets: Record<string, string>): Promise<void> {
    const folder = dirname(this.path);
    const temporary = join(folder, `.keys-${randomBytes(8).toString('hex')}.tmp`);
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const handle = await open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify({ format: FORMAT, secrets } satisfies KeyFile));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, this.path);
    } catch (error) {
      // The temporary file may never have been made (no folder for it): its removal failing changes nothing.
      await rm(temporary, { force: true }).catch(() => undefined);
      throw new SecureStorageUnavailableError('The key file cannot be written.', { cause: error });
    }
  }
}
