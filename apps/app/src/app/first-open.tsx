import { checkMosaicServer, type Keeping, type ServerCheck } from '@mosaic/core';
import type { ReactNode } from 'react';

import type { BuildConfig } from '../platform/build-config';
import { keepKeeping } from '../platform/keeping-choice';
import type { PlatformAdapters } from '../platform/services';
import { FirstOpenScreen } from '../screens/FirstOpenScreen';
import { SIGN_IN_PATH, UNLOCK_VAULT_PATH } from '../screens/SignInScreen';
import { VAULT_SETUP_PATH } from '../screens/paths';
import { createKeepingStore, type FirstOpenDropbox } from '../stores/keeping-store';
import { THEME_PREFERENCE_KEY, type PreferenceStorage } from '../stores/theme-store';
import { applyTheme, parseThemePreference, resolveTheme } from '../theme/theme';

export interface AskWhereToKeepOptions {
  platform: Pick<PlatformAdapters, 'kind' | 'fetch' | 'vaultFolders' | 'remoteFolders'>;
  buildConfig: Pick<BuildConfig, 'serverUrl'>;
  /** Connecting Dropbox (UC-57); none in a build without its app key. */
  dropbox?: FirstOpenDropbox | null;
  /** Why connecting Dropbox did not work, when the web version came back from Dropbox's page without it. */
  dropboxProblem?: string | null;
  /** Where the answer and the theme preference are kept. */
  preferences: PreferenceStorage;
  systemPrefersDark: boolean;
  /** Shows the question: in the app's root, before the app is composed. */
  render: (screen: ReactNode) => void;
  /** Whether an address answers as a Mosaic server: through the platform's fetch by default. */
  checkServer?: (address: string) => Promise<ServerCheck>;
}

/** The answer to the first-open question, and what the folder to sync through held when it was chosen (UC-56). */
export interface FirstOpenAnswer {
  keeping: Keeping;
  remoteContents: 'empty' | 'vault' | null;
}

/**
 * Asks where to keep the data (UC-54), on a device that opens with no vault, before the app is composed: the question,
 * then the vault folder on an installed app. Answers once the User answered, the answer kept among the device's
 * preferences.
 */
export function askWhereToKeep({
  platform,
  buildConfig,
  preferences,
  systemPrefersDark,
  render,
  dropbox = null,
  dropboxProblem = null,
  checkServer = (address) => checkMosaicServer(address, { fetch: platform.fetch }),
}: AskWhereToKeepOptions): Promise<FirstOpenAnswer> {
  applyTheme(resolveTheme(parseThemePreference(preferences.getItem(THEME_PREFERENCE_KEY)), systemPrefersDark));
  return new Promise((resolve) => {
    const store = createKeepingStore({
      platform: platform.kind,
      serverUrl: buildConfig.serverUrl,
      checkServer,
      folders: platform.vaultFolders ?? null,
      remoteFolders: platform.remoteFolders ?? null,
      dropbox,
      dropboxProblem,
      onKept: (keeping) => {
        keepKeeping(preferences, keeping);
        resolve({ keeping, remoteContents: store.getState().remoteContents });
      },
    });
    render(<FirstOpenScreen store={store} />);
  });
}

/**
 * Where the app opens once the question is answered (UC-54 step 4): a server's device goes on to sign in or register
 * (UC-01 to UC-03) when it was opened at its home; any other address it was opened at, such as an invitation's or a
 * password reset's link, opens as it was. A vault kept on the device opens where it was opened, the Today dashboard at
 * its home. Through a folder (UC-56) or Dropbox (UC-57), the vault is created in an empty one, and unlocked or paired in
 * one holding it.
 */
export function pathAfterAnswer(
  keeping: Keeping,
  opened: string,
  remoteContents: 'empty' | 'vault' | null = null,
): string {
  if (opened !== '/') {
    return opened;
  }
  if (keeping.kind === 'folder' || keeping.kind === 'dropbox') {
    // UC-56, UC-57: an empty folder gets the vault created in it; one holding a vault is joined, with the passphrase or
    // pairing.
    return remoteContents === 'empty' ? VAULT_SETUP_PATH : UNLOCK_VAULT_PATH;
  }
  return keeping.kind === 'server' ? SIGN_IN_PATH : opened;
}
