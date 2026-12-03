import { UnavailableRemote } from '../unavailable-remote';

/**
 * The Dropbox remote (FR-RM-03, FR-SY-24 to FR-SY-26): Mosaic's app folder on the user's Dropbox, through the
 * official SDK, with uploads conditional on a file's revision and long polling. A skeleton until UC-57 builds it.
 */
export class DropboxRemote extends UnavailableRemote {
  constructor() {
    super('dropbox', 'Syncing through Dropbox', 'UC-57');
  }
}
