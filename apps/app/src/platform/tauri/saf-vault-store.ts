import {
  assertVaultPath,
  fromBase64,
  toBase64,
  VaultFileNotFoundError,
  VaultPathTakenError,
  type VaultEntry,
  type VaultFolderState,
  type VaultStore,
} from '@mosaic/core';

import type { Invoke } from './invoke';

/** The prefix of a file the plugin is writing, which its listings leave out (VaultPaths.TEMPORARY_PREFIX in Kotlin). */
const TEMPORARY_PREFIX = '.mosaic-tmp-';

/** How many bytes `chunks` asks the plugin for at a time: they cross the IPC as base64. */
const CHUNK_BYTES = 1024 * 1024;

const FOLDER_STATES: readonly VaultFolderState[] = ['ready', 'missing', 'unreadable', 'no-permission'];

/**
 * A failure of the Storage Access Framework plugin that is not about the path: its message, and its code when the
 * plugin names one (`no-permission`: the user took back the app's permission to the folder, UC-17 AF-03).
 */
export class SafVaultStoreError extends Error {
  override readonly name = 'SafVaultStoreError';

  constructor(
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
  }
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
 * rejects with `{ message, code }`, naming the vault's own failures `not-found` and `path-taken`, and a permission taken
 * back `no-permission`.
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

  /**
   * The plugin has no command for a folder alone: writing a temporary file in it makes the folder and its parents, and
   * deleting the file leaves the folder, empty. The plugin's listings leave temporary files out meanwhile.
   */
  async makeFolder(path: string): Promise<void> {
    assertVaultPath(path);
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
    const temporary = `${path}/${TEMPORARY_PREFIX}${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
    await this.call('write', { path: temporary, content: '' });
    await this.call('delete', { path: temporary });
  }

  /**
   * The plugin cannot remove a folder yet: folders stay, empty, until the use case that lets the User pick this folder
   * (UC-54) gives it the command. Answers false, as for a folder that holds something.
   */
  // eslint-disable-next-line @typescript-eslint/require-await -- refusing an unsafe path as the other stores do
  async removeFolder(path: string): Promise<boolean> {
    assertVaultPath(path);
    return false;
  }

  /** The file in pieces the plugin reads from where the last stopped (UC-17): never held whole across the IPC. */
  async *chunks(path: string): AsyncIterable<Uint8Array> {
    assertVaultPath(path);
    for (let offset = 0; ;) {
      const { content } = (await this.call('read_chunk', { path, offset, length: CHUNK_BYTES })) as { content: string };
      const piece = fromBase64(content);
      if (piece.length === 0) {
        return;
      }
      yield piece;
      offset += piece.length;
      if (piece.length < CHUNK_BYTES) {
        return;
      }
    }
  }

  /**
   * Whether the folder can be read as a whole (UC-17 AF-03): `no-permission` once the user took the app's permission
   * back, which asks for the folder again.
   */
  async folderState(): Promise<VaultFolderState> {
    try {
      const { state } = (await this.call('folder_state', {})) as { state: string };
      return FOLDER_STATES.find((each) => each === state) ?? 'unreadable';
    } catch (error) {
      return error instanceof SafVaultStoreError && error.code === 'no-permission' ? 'no-permission' : 'unreadable';
    }
  }

  async folders(): Promise<string[]> {
    return ((await this.call('folders', {})) as { folders: string[] }).folders;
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
      throw new SafVaultStoreError(message, typeof code === 'string' ? code : null);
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
