import { UnavailableRemote } from '../unavailable-remote';

/**
 * The OneDrive remote (FR-RM-03, FR-SY-24 to FR-SY-26): Mosaic's app folder on the user's OneDrive, through
 * Microsoft Graph, with uploads conditional on an item's version tag and delta queries. A skeleton until UC-58
 * builds it.
 */
export class OneDriveRemote extends UnavailableRemote {
  constructor() {
    super('onedrive', 'Syncing through OneDrive', 'UC-58');
  }
}
