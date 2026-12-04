import type { FetchLike } from '@mosaic/core';

import type { PreferenceStorage } from '../../stores/theme-store';
import type { Updater } from '../../stores/update-store';
import type { PlatformAdapters } from '../services';
import { createAndroidGoogleIdentity } from './android-google-identity';
import { createDesktopGoogleIdentity } from './desktop-google-identity';
import type { Invoke } from './invoke';
import { SafVaultStore } from './saf-vault-store';
import { TauriFsVaultStore, type FsApi } from './tauri-fs-vault-store';
import { TauriNotifier, type NotificationPlugin } from './tauri-notifier';
import { TauriSecureStorage } from './tauri-secure-storage';
import { openTauriSqlExecutor } from './tauri-sql-executor';

/** What the Tauri implementations reach the shell through: the plugins' functions (tauri-modules.ts). */
export interface TauriModules {
  invoke: Invoke;
  fs: FsApi;
  appDataDir: () => Promise<string>;
  notification: NotificationPlugin;
  /** The HTTP plugin's fetch, which takes how many redirects to follow. */
  fetch: (url: string, init: RequestInit & { maxRedirections?: number }) => Promise<Response>;
  /** The updater plugin; only the desktop apps use it. */
  updater: Updater;
  /** Where the app keeps its display preferences; on Android, the vault folder the user picked. */
  preferences: PreferenceStorage;
}

/**
 * The vault folder's tree address on Android, once the user picked one: the folder is the user's choice
 * (FR-VK-06), made with pickSafFolder by the use case that sets up the vault.
 */
export const VAULT_FOLDER_KEY = 'mosaic.vault-folder';

/**
 * The installed apps' implementations (IR-12), on Windows and Linux (`desktop`) and Android: the SQL plugin's
 * database, the vault folder through the fs plugin (and on Android, once picked, through the Storage Access
 * Framework plugin), the OS keychain through Mosaic's commands, system notifications, and the HTTP plugin, which
 * reaches a server without the web view's cross-origin rules. Google sign-in (UC-03) goes through the system browser
 * with the desktop client on Windows and Linux, and through Credential Manager with the web client on Android.
 */
export function createTauriPlatform(kind: 'desktop' | 'android', tauri: TauriModules): PlatformAdapters {
  // A token never follows a redirect elsewhere (NFR-05): the HTTP plugin answers a redirect as it is.
  const fetch: FetchLike = (url, init) => tauri.fetch(url, { ...init, maxRedirections: 0 });
  return {
    kind,
    fetch,
    openSqlExecutor: () => openTauriSqlExecutor(tauri.invoke),
    async openVaultStore() {
      const folder = kind === 'android' ? tauri.preferences.getItem(VAULT_FOLDER_KEY) : null;
      if (folder !== null) {
        return new SafVaultStore(tauri.invoke, folder);
      }
      return new TauriFsVaultStore(`${await tauri.appDataDir()}/vault`, tauri.fs);
    },
    openSecureStorage: () => Promise.resolve(new TauriSecureStorage(tauri.invoke)),
    notifier: new TauriNotifier(tauri.notification),
    googleIdentity({ webClientId, desktopClientId, desktopClientSecret }) {
      if (kind === 'android') {
        return webClientId === null ? null : createAndroidGoogleIdentity({ webClientId, invoke: tauri.invoke });
      }
      return desktopClientId === null || desktopClientSecret === null
        ? null
        : createDesktopGoogleIdentity({
            clientId: desktopClientId,
            clientSecret: desktopClientSecret,
            invoke: tauri.invoke,
            fetch,
          });
    },
    // Android's updates come from where it was installed from.
    ...(kind === 'desktop' ? { updater: tauri.updater } : {}),
  };
}
