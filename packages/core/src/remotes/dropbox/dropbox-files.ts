import type { files } from 'dropbox';

import { VaultFileNotFoundError } from '../../storage/errors';
import type { VaultEntry, VaultFolderState } from '../../storage/vault-store';
import type { RemoteFiles } from '../remote-files';
import { DropboxRouteError, type DropboxClient } from './dropbox-client';

// The files of Mosaic's app folder on Dropbox (UC-57 step 2, FR-RM-04), as the folder remote's logic reads and writes
// them (remote-files.ts): layout 1, the same as a folder's. Each method is one or a few of Dropbox's calls:
//
//   read     files/download
//   chunks   files/download with Range, so a revision's header is read without its content
//   write    files/upload, mode overwrite: only under the lock (vault/envelopes, vault/devices, keys/…)
//   create   files/upload, mode add without renaming: Dropbox makes the file only where none is, in one step; the lock
//            is taken this way, and every revision file is written this way, so no write ever replaces another's
//   delete   files/delete_v2
//   stat     files/get_metadata
//   list     an index of the app folder, read whole once with files/list_folder (recursive) and then kept with
//            files/list_folder/continue from its cursor; read whole again when Dropbox resets the cursor
//
// The app folder's root is `/` to the API, which Dropbox places in Apps/<app name> of the User's Dropbox.

/** How much of a file one ranged download reads: enough for a revision's header. */
const CHUNK_BYTES = 16 * 1024;

function apiPath(path: string): string {
  return path === '' ? '' : `/${path}`;
}

function entryOf(file: files.FileMetadataReference | files.FileMetadata): VaultEntry {
  return {
    path: (file.path_display ?? file.path_lower ?? '').replace(/^\//u, ''),
    size: file.size,
    modifiedAt: new Date(file.server_modified),
  };
}

function isNotFound(error: unknown): boolean {
  return error instanceof DropboxRouteError && /(^|\/)not_found\//u.test(error.summary);
}

function bytesOf(result: {
  fileBinary?: Uint8Array;
  fileBlob?: { arrayBuffer(): Promise<ArrayBuffer> };
}): Promise<Uint8Array> {
  if (result.fileBinary !== undefined) {
    return Promise.resolve(new Uint8Array(result.fileBinary));
  }
  if (result.fileBlob !== undefined) {
    return result.fileBlob.arrayBuffer().then((buffer) => new Uint8Array(buffer));
  }
  return Promise.resolve(new Uint8Array());
}

export class DropboxFiles implements RemoteFiles {
  /** The app folder's files by their lowercase path, as the cursor last left them. */
  private readonly index = new Map<string, VaultEntry>();
  private cursor: string | null = null;
  /** The index's refresh under way: one at a time, so two readers never move one cursor twice. */
  private refreshing: Promise<void> = Promise.resolve();

  constructor(private readonly client: DropboxClient) {}

  async read(path: string): Promise<Uint8Array> {
    try {
      const result = await this.client.call((dropbox) => dropbox.filesDownload({ path: apiPath(path) }));
      return await bytesOf(result);
    } catch (error) {
      throw isNotFound(error) ? new VaultFileNotFoundError({ cause: error }) : error;
    }
  }

  async *chunks(path: string): AsyncIterable<Uint8Array> {
    for (let offset = 0; ;) {
      let result: files.FileMetadata & { fileBinary?: Uint8Array; fileBlob?: { arrayBuffer(): Promise<ArrayBuffer> } };
      try {
        result = await this.client.call((dropbox) =>
          dropbox.filesDownload(
            { path: apiPath(path) },
            { extraHeaders: { Range: `bytes=${offset}-${offset + CHUNK_BYTES - 1}` } },
          ),
        );
      } catch (error) {
        if (isNotFound(error)) {
          throw new VaultFileNotFoundError({ cause: error });
        }
        throw error;
      }
      const bytes = await bytesOf(result);
      if (bytes.length > 0) {
        yield bytes;
      }
      offset += bytes.length;
      if (bytes.length === 0 || offset >= result.size) {
        return;
      }
    }
  }

  async write(path: string, content: Uint8Array): Promise<void> {
    const file = await this.client.call((dropbox) =>
      dropbox.filesUpload({
        path: apiPath(path),
        mode: { '.tag': 'overwrite' },
        autorename: false,
        mute: true,
        contents: content,
      }),
    );
    this.index.set(path.toLowerCase(), entryOf(file));
  }

  async create(path: string, content: Uint8Array): Promise<boolean> {
    try {
      const file = await this.client.call((dropbox) =>
        dropbox.filesUpload({
          path: apiPath(path),
          mode: { '.tag': 'add' },
          autorename: false,
          strict_conflict: true,
          mute: true,
          contents: content,
        }),
      );
      this.index.set(path.toLowerCase(), entryOf(file));
      return true;
    } catch (error) {
      if (error instanceof DropboxRouteError && error.summary.startsWith('path/conflict')) {
        return false;
      }
      throw error;
    }
  }

  async stat(path: string): Promise<VaultEntry | null> {
    try {
      const metadata = await this.client.call((dropbox) => dropbox.filesGetMetadata({ path: apiPath(path) }));
      return metadata['.tag'] === 'file' ? entryOf(metadata) : null;
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }
  }

  async delete(path: string): Promise<boolean> {
    try {
      await this.client.call((dropbox) => dropbox.filesDeleteV2({ path: apiPath(path) }));
      this.index.delete(path.toLowerCase());
      return true;
    } catch (error) {
      if (isNotFound(error)) {
        this.index.delete(path.toLowerCase());
        return false;
      }
      throw error;
    }
  }

  /** Every file under `folder` (all of them when omitted), as Dropbox holds them now, sorted by path. */
  async list(folder?: string): Promise<VaultEntry[]> {
    await this.refresh();
    const prefix = folder === undefined || folder === '' ? '' : `${folder.toLowerCase()}/`;
    return [...this.index.entries()]
      .filter(([lower]) => lower.startsWith(prefix))
      .map(([, entry]) => entry)
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  /** The app folder is always there for a connected app: Dropbox makes it at the first upload. */
  folderState(): Promise<VaultFolderState> {
    return Promise.resolve('ready');
  }

  /** The account's space (UC-55 AF-03): what it uses, all of the User's files counted, and what it is allocated. */
  async space(): Promise<{ used: number; allocated: number | null }> {
    const usage = await this.client.call((dropbox) => dropbox.usersGetSpaceUsage());
    const allocation = usage.allocation as { '.tag': string; allocated?: number };
    return { used: usage.used, allocated: typeof allocation.allocated === 'number' ? allocation.allocated : null };
  }

  /** Brings the index up to Dropbox's state: from its cursor, or whole when it has none or Dropbox reset it. */
  private refresh(): Promise<void> {
    const next = this.refreshing.catch(() => undefined).then(() => this.readChanges());
    this.refreshing = next;
    return next;
  }

  private async readChanges(): Promise<void> {
    let page: files.ListFolderResult;
    if (this.cursor === null) {
      page = await this.listWhole();
    } else {
      try {
        const cursor = this.cursor;
        page = await this.client.call((dropbox) => dropbox.filesListFolderContinue({ cursor }));
      } catch (error) {
        if (!(error instanceof DropboxRouteError && error.summary.startsWith('reset'))) {
          throw error;
        }
        page = await this.listWhole();
      }
    }
    for (;;) {
      this.apply(page.entries);
      if (!page.has_more) {
        this.cursor = page.cursor;
        return;
      }
      const cursor = page.cursor;
      page = await this.client.call((dropbox) => dropbox.filesListFolderContinue({ cursor }));
    }
  }

  private async listWhole(): Promise<files.ListFolderResult> {
    this.index.clear();
    this.cursor = null;
    return this.client.call((dropbox) => dropbox.filesListFolder({ path: '', recursive: true }));
  }

  private apply(entries: files.ListFolderResult['entries']): void {
    for (const entry of entries) {
      const lower = (entry.path_lower ?? '').replace(/^\//u, '');
      if (entry['.tag'] === 'file') {
        this.index.set(lower, entryOf(entry));
      } else if (entry['.tag'] === 'deleted') {
        // A deleted folder takes its files with it.
        this.index.delete(lower);
        for (const key of [...this.index.keys()]) {
          if (key.startsWith(`${lower}/`)) {
            this.index.delete(key);
          }
        }
      }
    }
  }
}
