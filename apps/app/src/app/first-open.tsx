import { checkMosaicServer, type Keeping, type ServerCheck } from '@mosaic/core';
import type { ReactNode } from 'react';

import type { BuildConfig } from '../platform/build-config';
import { keepKeeping } from '../platform/keeping-choice';
import type { PlatformAdapters } from '../platform/services';
import { FirstOpenScreen } from '../screens/FirstOpenScreen';
import { SIGN_IN_PATH } from '../screens/SignInScreen';
import { createKeepingStore } from '../stores/keeping-store';
import { THEME_PREFERENCE_KEY, type PreferenceStorage } from '../stores/theme-store';
import { applyTheme, parseThemePreference, resolveTheme } from '../theme/theme';

export interface AskWhereToKeepOptions {
  platform: Pick<PlatformAdapters, 'kind' | 'fetch' | 'vaultFolders'>;
  buildConfig: Pick<BuildConfig, 'serverUrl'>;
  /** Where the answer and the theme preference are kept. */
  preferences: PreferenceStorage;
  systemPrefersDark: boolean;
  /** Shows the question: in the app's root, before the app is composed. */
  render: (screen: ReactNode) => void;
  /** Whether an address answers as a Mosaic server: through the platform's fetch by default. */
  checkServer?: (address: string) => Promise<ServerCheck>;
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
  checkServer = (address) => checkMosaicServer(address, { fetch: platform.fetch }),
}: AskWhereToKeepOptions): Promise<Keeping> {
  applyTheme(resolveTheme(parseThemePreference(preferences.getItem(THEME_PREFERENCE_KEY)), systemPrefersDark));
  return new Promise((resolve) => {
    const store = createKeepingStore({
      platform: platform.kind,
      serverUrl: buildConfig.serverUrl,
      checkServer,
      folders: platform.vaultFolders ?? null,
      onKept: (keeping) => {
        keepKeeping(preferences, keeping);
        resolve(keeping);
      },
    });
    render(<FirstOpenScreen store={store} />);
  });
}

/**
 * Where the app opens once the question is answered (UC-54 step 4): a server's device goes on to sign in or register
 * (UC-01 to UC-03) when it was opened at its home; any other address it was opened at, such as an invitation's or a
 * password reset's link, opens as it was. A vault kept on the device opens where it was opened, the Today dashboard at
 * its home.
 */
export function pathAfterAnswer(keeping: Keeping, opened: string): string {
  return keeping.kind === 'server' && opened === '/' ? SIGN_IN_PATH : opened;
}
