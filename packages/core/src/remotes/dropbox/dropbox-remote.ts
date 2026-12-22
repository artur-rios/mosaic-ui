import { FolderRemote, type FolderRemoteOptions } from '../folder/folder-remote';
import type { DropboxClient } from './dropbox-client';
import { DropboxFiles } from './dropbox-files';

// The Dropbox remote (UC-57, FR-RM-03, FR-RM-04, FR-SY-24 to FR-SY-26): Mosaic's app folder on the User's Dropbox,
// holding layout 1, the same files a folder remote holds (UC-56), kept by the same logic over Dropbox's API
// (dropbox-files.ts): encrypted revisions under random names, the envelopes, the wrapped content keys, the signed device
// list, the move record, the day of the last purge, pairing files, and the lock.
//
// FR-SY-24 holds as it does in a folder. Every write takes the lock, which is a file Dropbox makes only where none is
// (an upload in `add` mode, without renaming): of two devices, one makes it and the other waits. Under the lock, the
// upload's base is checked against the item's current revision, read from the listing; a stale base is refused as a
// conflict (AF-01, UC-15 AF-01). The new revision is a new file, also made in `add` mode, so it never replaces another
// device's. Dropbox's `update` mode, conditional on a file's `rev`, is not used: in layout 1 no item file is ever updated
// in place (each revision is a new file and the older one is deleted), so no file's `rev` stands for an item's current
// revision.

export class DropboxRemote extends FolderRemote {
  readonly dropboxFiles: DropboxFiles;

  constructor(
    readonly client: DropboxClient,
    options: Omit<FolderRemoteOptions, 'kind'> = {},
    files: DropboxFiles = new DropboxFiles(client),
  ) {
    super(files, { ...options, kind: 'dropbox' });
    this.dropboxFiles = files;
  }
}
