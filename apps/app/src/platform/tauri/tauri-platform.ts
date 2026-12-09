import type { FetchLike } from '@mosaic/core';

import type { PreferenceStorage } from '../../stores/theme-store';
import type { Updater } from '../../stores/update-store';
import type { PlatformAdapters } from '../services';
import { createAndroidGoogleIdentity } from './android-google-identity';
import { createDesktopGoogleIdentity } from './desktop-google-identity';
import type { Invoke } from './invoke';
import { openVaultFile } from './open-vault-file';
import { saveFileWithDialog, type SaveDialog } from './save-file';
import { SafVaultStore } from './saf-vault-store';
import { TauriFsError, TauriFsVaultStore, type FsApi } from './tauri-fs-vault-store';
import { TauriNotifier, TauriReminderScheduler, type NotificationPlugin } from './tauri-notifier';
import { TauriSecureStorage } from './tauri-secure-storage';
import { openTauriSqlExecutor } from './tauri-sql-executor';

/** What the Tauri implementations reach the shell through: the plugins' functions (tauri-modules.ts). */
export interface TauriModules {
  invoke: Invoke;
  fs: FsApi;
  appDataDir: () => Promise<string>;
  /** The user's Documents folder, as the system names it; rejects where it names none (Linux without XDG user folders). */
  documentDir: () => Promise<string>;
  homeDir: () => Promise<string>;
  notification: NotificationPlugin;
  /** The HTTP plugin's fetch, which takes how many redirects to follow. */
  fetch: (url: string, init: RequestInit & { maxRedirections?: number }) => Promise<Response>;
  /** The updater plugin; only the desktop apps use it. */
  updater: Updater;
  /** The dialog plugin's save dialog: where the User chooses to save a file the app made (UC-27). */
  saveDialog: SaveDialog;
  /** Writes the file at the place the save dialog answered, replacing what is there. */
  writeChosenFile: (path: string, data: Uint8Array) => Promise<void>;
  /** Where the app keeps its display preferences; on Android, the vault folder the user picked. */
  preferences: PreferenceStorage;
}

/**
 * The vault folder's tree address on Android, once the user picked one: the folder is the user's choice
 * (FR-VK-06), made with pickSafFolder by the use case that sets up the vault.
 */
export const VAULT_FOLDER_KEY = 'mosaic.vault-folder';

/**
 * Where the Windows and Linux apps keep the vault folder until UC-54 lets the User choose another: a `Mosaic` folder in
 * the user's Documents folder, which other apps (an editor, a backup tool, Obsidian) can reach, as FR-NO-08 and NFR-13
 * mean them to. Where the system names no Documents folder, `Documents` in the home folder. The capability's fs scope
 * (capabilities/desktop.json) admits these two places and nothing else outside the app's own data.
 */
export async function desktopVaultFolder(tauri: Pick<TauriModules, 'documentDir' | 'homeDir'>): Promise<string> {
  const documents = await tauri.documentDir().catch(async () => `${await tauri.homeDir()}/Documents`);
  return `${documents}/Mosaic`;
}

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
    // The vault folder (UC-18), until UC-54 lets the User choose: Mosaic in the Documents folder on Windows and Linux,
    // made when missing; on Android the app's own storage, or the folder picked through the Storage Access Framework.
    async openVaultStore() {
      if (kind === 'desktop') {
        const root = await desktopVaultFolder(tauri);
        await tauri.fs.mkdir(root, { recursive: true }).catch((error: unknown) => {
          throw error instanceof Error ? error : new TauriFsError(String(error));
        });
        return new TauriFsVaultStore(root, tauri.fs);
      }
      const folder = tauri.preferences.getItem(VAULT_FOLDER_KEY);
      if (folder !== null) {
        return new SafVaultStore(tauri.invoke, folder);
      }
      return new TauriFsVaultStore(`${await tauri.appDataDir()}/vault`, tauri.fs);
    },
    // The Trash area (UC-50): trash in the app's own data folder on every platform, outside the vault folder wherever
    // that is, so other apps and the note index never see it. The capability's fs scope admits it.
    openTrashStore: async () => new TauriFsVaultStore(`${await tauri.appDataDir()}/trash`, tauri.fs),
    openSecureStorage: () => Promise.resolve(new TauriSecureStorage(tauri.invoke)),
    notifier: new TauriNotifier(tauri.notification),
    // Android schedules the events' reminders with the system, so they show while the app is closed (UC-41); the desktop
    // apps notify them while they run, as the web version does.
    ...(kind === 'android' ? { reminderScheduler: new TauriReminderScheduler(tauri.notification) } : {}),
    // A file that is not a note opens in the system's app for it (UC-23 AF-03).
    openVaultFile: (vault, path) => openVaultFile(kind, tauri.invoke, vault, path),
    // An image the app made is saved where the system's save dialog says (UC-27 step 2).
    saveFile: (file) => saveFileWithDialog({ save: tauri.saveDialog, write: tauri.writeChosenFile }, file),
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
