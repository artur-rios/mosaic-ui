import {
  assertVaultPath,
  fromBase64,
  toBase64,
  VaultFileNotFoundError,
  VaultPathTakenError,
  type VaultEntry,
  type VaultStore,
} from '@mosaic/core';

import type { Invoke } from './invoke';

/** A failure of the Storage Access Framework plugin that is not about the path: its message. */
export class SafVaultStoreError extends Error {
  override readonly name = 'SafVaultStoreError';
}

interface WireEntry {
  path: string;
  size: number;
  /** Milliseconds since the epoch. */
  modifiedAt: number;
}

/** A Kotlin plugin's `invoke.reject(message, code)`, as the page receives it. */
function pluginError(error: unknown): { message: string; code?: unknown } {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return { message: String(error.message), code: 'code' in error ? error.code : undefined };
  }
  return { message: String(error) };
}

function entry({ path, size, modifiedAt }: WireEntry): VaultEntry {
  return { path, size, modifiedAt: new Date(modifiedAt) };
}

/**
 * The vault folder on Android, which the user picks anywhere on the device (FR-VK-06): Android reaches it only
 * through the Storage Access Framework, so Mosaic's Kotlin plugin (src-tauri/plugins/mosaic-vault) does the file
 * operations on the folder's tree address (`content://…/tree/…`). Contents cross the IPC as base64. The plugin
 * rejects with `{ message, code }`, naming the vault's own failures `not-found` and `path-taken`.
 */
export class SafVaultStore implements VaultStore {
  constructor(
    private readonly invoke: Invoke,
    private readonly folder: string,
  ) {}

  async read(path: string): Promise<Uint8Array> {
    assertVaultPath(path);
    const { content } = (await this.call('read', { path })) as { content: string };
    return fromBase64(content);
  }

  async write(path: string, content: Uint8Array): Promise<void> {
    assertVaultPath(path);
    await this.call('write', { path, content: toBase64(content) });
  }

  async list(folder?: string): Promise<VaultEntry[]> {
    if (folder !== undefined) {
      assertVaultPath(folder);
    }
    const { entries } = (await this.call('list', { path: folder })) as { entries: WireEntry[] };
    return entries.map(entry);
  }

  async stat(path: string): Promise<VaultEntry | null> {
    assertVaultPath(path);
    const answer = (await this.call('stat', { path })) as { entry: WireEntry | null };
    return answer.entry === null ? null : entry(answer.entry);
  }

  async delete(path: string): Promise<boolean> {
    assertVaultPath(path);
    return ((await this.call('delete', { path })) as { deleted: boolean }).deleted;
  }

  async move(from: string, to: string): Promise<void> {
    assertVaultPath(from);
    assertVaultPath(to);
    await this.call('move', { from, to });
  }

  private async call(command: string, args: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.invoke(`plugin:mosaic-vault|${command}`, { folder: this.folder, ...args });
    } catch (error) {
      const { message, code } = pluginError(error);
      if (code === 'not-found') {
        throw new VaultFileNotFoundError();
      }
      if (code === 'path-taken') {
        throw new VaultPathTakenError();
      }
      throw new SafVaultStoreError(message);
    }
  }
}

/**
 * Asks the user for a folder with the system's folder picker, keeping the app's permission to it across restarts;
 * answers its tree address, or null when the user cancels.
 */
export async function pickSafFolder(invoke: Invoke): Promise<string | null> {
  return ((await invoke('plugin:mosaic-vault|pick_folder')) as { folder: string | null }).folder;
}
