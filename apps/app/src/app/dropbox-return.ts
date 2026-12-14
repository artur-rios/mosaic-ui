import { DROPBOX_CALLBACK_PATH, MosaicError } from '@mosaic/core';

import {
  completeDropboxRedirect,
  dropboxContents,
  waitingDropboxPurpose,
  type DropboxPurpose,
  type DropboxSetup,
} from '../platform/dropbox-connector';
import { keepKeeping } from '../platform/keeping-choice';
import type { PreferenceStorage } from '../stores/theme-store';
import { pathAfterAnswer } from './first-open';

/** Where the app goes on after the web version came back from Dropbox's page (UC-57 step 1). */
export interface DropboxReturn {
  /** What the connection was for. */
  purpose: DropboxPurpose;
  /** Whether Dropbox is connected now: the tokens are kept. */
  connected: boolean;
  /** Why it is not, in the User's words; null when it is. */
  problem: string | null;
  /** Where the app opens: the screen the connection was asked from, or, from the first-open question, what comes next. */
  path: string;
}

export interface DropboxReturnOptions {
  /** The address the page opened at: its path and its query. */
  pathname: string;
  search: string;
  /** The tab's session storage, where the attempt waited. */
  session: PreferenceStorage & { removeItem(key: string): void };
  /** The app's preferences, where the answer to the first-open question is kept. */
  preferences: PreferenceStorage;
  setup: DropboxSetup | null;
}

function problemOf(error: unknown): string {
  return error instanceof MosaicError ? error.message : 'Dropbox could not be connected: try again.';
}

/** Where each purpose goes back to once connected, or not. */
function pathOf(purpose: DropboxPurpose): string {
  return purpose === 'move' || purpose === 'reconnect' ? '/settings' : '/';
}

/**
 * The web version opened at DROPBOX_CALLBACK_PATH (UC-57 step 1): the code Dropbox answered is exchanged for the tokens,
 * kept in secure storage, and the app goes on where the connection was asked. From the first-open question, the answer
 * is kept now, and the app opens to create the vault in an empty app folder or to join the one there. Null when the
 * page opened anywhere else.
 */
export async function returnFromDropbox({
  pathname,
  search,
  session,
  preferences,
  setup,
}: DropboxReturnOptions): Promise<DropboxReturn | null> {
  if (pathname !== DROPBOX_CALLBACK_PATH) {
    return null;
  }
  const waiting = waitingDropboxPurpose(session) ?? 'first-open';
  let purpose: DropboxPurpose;
  try {
    purpose = await completeDropboxRedirect({ query: search, storage: session, setup });
  } catch (error) {
    return { purpose: waiting, connected: false, problem: problemOf(error), path: pathOf(waiting) };
  }
  if (purpose !== 'first-open' || setup === null) {
    return { purpose, connected: true, problem: null, path: pathOf(purpose) };
  }
  let contents: 'empty' | 'vault';
  try {
    contents = await dropboxContents(setup);
  } catch (error) {
    return { purpose, connected: false, problem: problemOf(error), path: '/' };
  }
  keepKeeping(preferences, { kind: 'dropbox' });
  return { purpose, connected: true, problem: null, path: pathAfterAnswer({ kind: 'dropbox' }, '/', contents) };
}
