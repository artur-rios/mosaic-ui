import { inspectRemoteFolder, RemoteFolderNotEmptyError, type FetchLike } from '@mosaic/core';

import type { RemoteFolderChoice, VaultFolderChoice, VaultFolderPicker } from '../../stores/keeping-store';
import type { PreferenceStorage } from '../../stores/theme-store';
import type { Updater } from '../../stores/update-store';
import { cameraQrScanner, type CameraEnvironment } from '../camera-qr-scanner';
import type { RemoteFolders } from '../remote-folders';
import type { PlatformAdapters } from '../services';
import { canReadAndWrite } from '../vault-folder-check';
import { createAndroidGoogleIdentity } from './android-google-identity';
import { androidQrScanner, type BarcodeScannerPlugin } from './android-qr-scanner';
import { createDesktopGoogleIdentity } from './desktop-google-identity';
import type { Invoke } from './invoke';
import { openVaultFile } from './open-vault-file';
import { saveFileWithDialog, type SaveDialog } from './save-file';
import { pickSafFolder, SafVaultStore } from './saf-vault-store';
import { TauriFsVaultStore, type FsApi } from './tauri-fs-vault-store';
import { TauriNotifier, TauriReminderScheduler, type NotificationPlugin } from './tauri-notifier';
import { TauriSecureStorage } from './tauri-secure-storage';
import { openTauriSqlExecutor } from './tauri-sql-executor';
import { tauriBillingPageOpener } from './tauri-billing-page';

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
  /** Watches a folder with what is in it (the fs plugin's debounced watcher); answers what stops it. */
  watch: (path: string, onChange: () => void) => Promise<() => void>;
  /** The barcode scanner plugin, which reads the pairing QR code on Android (UC-11 step 3); mobile only. */
  barcodeScanner: BarcodeScannerPlugin;
  /** The web view's own camera, which reads the pairing QR code on Windows and Linux (UC-11 step 3). */
  camera: CameraEnvironment;
  /** Where the app keeps its display preferences; on Android, the vault folder the user picked. */
  preferences: PreferenceStorage;
}

/**
 * The vault folder's tree address on Android, once the user picked one: the folder is the user's choice
 * (FR-VK-06), made with pickSafFolder at the first-open question (UC-54 step 2); empty for the app's own storage.
 */
export const VAULT_FOLDER_KEY = 'mosaic.vault-folder';

/**
 * The Windows and Linux apps' default vault folder, which the first-open question offers (UC-54 step 2): a `Mosaic`
 * folder in the user's Documents folder, which other apps (an editor, a backup tool, Obsidian) can reach, as FR-NO-08
 * and NFR-13 mean them to. Where the system names no Documents folder, `Documents` in the home folder. The capability's
 * fs scope (capabilities/desktop.json) admits these two places and nothing else outside the app's own data; a folder
 * the User picks instead is added to it by the shell's own command (src-tauri/src/vault_folder.rs).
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
/** Android's default vault folder, as the User reads it: the app's own storage, which no other app reaches. */
const ANDROID_OWN_STORAGE = "Mosaic's own storage on this device";

/** What the shell's `choose_vault_folder` answers (src-tauri/src/vault_folder.rs). */
interface ChosenFolder {
  kind: 'chosen' | 'cancelled' | 'unusable';
  folder?: string | null;
}

/** The vault folder the User picked on Windows or Linux, which the shell keeps; null for the default. */
async function chosenDesktopFolder(tauri: Pick<TauriModules, 'invoke'>): Promise<string | null> {
  const folder = await tauri.invoke('vault_folder');
  return typeof folder === 'string' && folder !== '' ? folder : null;
}

/**
 * Choosing the vault folder on Windows and Linux (UC-54 step 2, AF-02): Documents/Mosaic, made when missing, or a folder
 * picked in the system's dialog by the shell, which checks it can be read and written, keeps it, and admits it to the
 * file system scope; the page never names a folder to admit.
 */
function desktopVaultFolders(tauri: TauriModules): VaultFolderPicker {
  return {
    defaultFolder: () => desktopVaultFolder(tauri),
    async useDefault() {
      const root = await desktopVaultFolder(tauri);
      try {
        await tauri.fs.mkdir(root, { recursive: true });
      } catch {
        return { kind: 'unusable', folder: root };
      }
      if (!(await canReadAndWrite(new TauriFsVaultStore(root, tauri.fs)))) {
        return { kind: 'unusable', folder: root };
      }
      await tauri.invoke('forget_vault_folder');
      return { kind: 'chosen', folder: root };
    },
    async choose() {
      const answer = (await tauri.invoke('choose_vault_folder')) as ChosenFolder;
      if (answer.kind === 'chosen' && typeof answer.folder === 'string') {
        return { kind: 'chosen', folder: answer.folder };
      }
      return answer.kind === 'unusable' ? { kind: 'unusable', folder: answer.folder ?? null } : { kind: 'cancelled' };
    },
    current: async () => (await chosenDesktopFolder(tauri)) ?? (await desktopVaultFolder(tauri)),
  };
}

/** What the shell's `choose_remote_folder` answers (src-tauri/src/remote_folder.rs). */
interface ChosenRemote {
  kind: 'chosen' | 'cancelled' | 'unusable' | 'overlaps';
  folder?: string | null;
}

/**
 * The folder the vault syncs through on Windows and Linux (UC-56 step 1): picked in the system's dialog by the shell,
 * which refuses the vault folder, a folder inside it or holding it, checks it can be read and written, keeps it and
 * admits it to the file system scope; then what it holds is read here: nothing yet, or a vault, and anything else is
 * refused and forgotten. The fs plugin watches it for the other programs' changes.
 */
function desktopRemoteFolders(tauri: TauriModules, vaultFolders: VaultFolderPicker): RemoteFolders {
  const open = (path: string) => new TauriFsVaultStore(path, tauri.fs, { makesRoot: false });
  return {
    async choose(): Promise<RemoteFolderChoice> {
      const vault = await vaultFolders.current();
      const answer = (await tauri.invoke('choose_remote_folder', { vault })) as ChosenRemote;
      const folder = typeof answer.folder === 'string' ? answer.folder : null;
      if (answer.kind === 'unusable') {
        return { kind: 'unusable', folder };
      }
      if (answer.kind === 'overlaps' && folder !== null) {
        return { kind: 'overlaps', folder };
      }
      if (answer.kind !== 'chosen' || folder === null) {
        return { kind: 'cancelled' };
      }
      try {
        return { kind: 'chosen', folder, contents: await inspectRemoteFolder(open(folder)) };
      } catch (error) {
        await tauri.invoke('forget_remote_folder');
        return error instanceof RemoteFolderNotEmptyError
          ? { kind: 'not-empty', folder }
          : { kind: 'unusable', folder };
      }
    },
    open,
    watch: (path, onChange) => tauri.watch(path, onChange),
  };
}

/**
 * Choosing the vault folder on Android (UC-54 step 2, FR-VK-06, AF-02): the app's own storage, or a folder picked with
 * the system's picker through the Storage Access Framework plugin, which keeps the app's permission to it; the folder
 * is kept once a probe file can be written, read and removed through the plugin.
 */
function androidVaultFolders(tauri: TauriModules): VaultFolderPicker {
  return {
    defaultFolder: () => Promise.resolve(ANDROID_OWN_STORAGE),
    useDefault() {
      tauri.preferences.setItem(VAULT_FOLDER_KEY, '');
      return Promise.resolve<VaultFolderChoice>({ kind: 'chosen', folder: ANDROID_OWN_STORAGE });
    },
    async choose() {
      const folder = await pickSafFolder(tauri.invoke);
      if (folder === null) {
        return { kind: 'cancelled' };
      }
      if (!(await canReadAndWrite(new SafVaultStore(tauri.invoke, folder)))) {
        // A tree address names no folder the User would recognize.
        return { kind: 'unusable', folder: null };
      }
      tauri.preferences.setItem(VAULT_FOLDER_KEY, folder);
      return { kind: 'chosen', folder };
    },
    current: () =>
      Promise.resolve(
        (tauri.preferences.getItem(VAULT_FOLDER_KEY) ?? '') === ''
          ? ANDROID_OWN_STORAGE
          : 'A folder you picked on this device',
      ),
  };
}

export function createTauriPlatform(kind: 'desktop' | 'android', tauri: TauriModules): PlatformAdapters {
  // A token never follows a redirect elsewhere (NFR-05): the HTTP plugin answers a redirect as it is.
  const fetch: FetchLike = (url, init) => tauri.fetch(url, { ...init, maxRedirections: 0 });
  const vaultFolders = kind === 'desktop' ? desktopVaultFolders(tauri) : androidVaultFolders(tauri);
  return {
    kind,
    fetch,
    openSqlExecutor: () => openTauriSqlExecutor(tauri.invoke),
    // The vault folder (UC-18), as the User chose it (UC-54): on Windows and Linux the folder picked, or Mosaic in the
    // Documents folder; on Android the folder picked through the Storage Access Framework, or the
    // app's own storage.
    vaultFolders,
    // The folder the vault syncs through (UC-56): the Windows and Linux apps' only (FR-RM-02).
    ...(kind === 'desktop' ? { remoteFolders: desktopRemoteFolders(tauri, vaultFolders) } : {}),
    async openVaultStore() {
      if (kind === 'desktop') {
        // Made when it was chosen (UC-54), and not again here: a folder that went is the User's to put back or choose
        // again (UC-17 AF-03), never one to fill anew while the index holds its files.
        const root = (await chosenDesktopFolder(tauri)) ?? (await desktopVaultFolder(tauri));
        return new TauriFsVaultStore(root, tauri.fs, { makesRoot: false });
      }
      const folder = tauri.preferences.getItem(VAULT_FOLDER_KEY);
      if (folder !== null && folder !== '') {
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
    // Dropbox is connected in the system browser, which Dropbox redirects to Mosaic's loopback port (UC-57): the shell's
    // `dropbox_authorize` answers the redirect's query, or its failure's code.
    dropboxAuthorization: {
      kind: 'prompt',
      authorize: async (authorizationUrl) => String(await tauri.invoke('dropbox_authorize', { authorizationUrl })),
    },
    // The checkout and the customer area open in the system's browser (UC-72 step 3, UC-74 step 1), the shell checking
    // their address.
    billingPage: tauriBillingPageOpener(tauri.invoke),
    // The pairing QR code (UC-11 step 3): Android's own scanner, and the web view's camera on Windows and Linux.
    qrScanner: kind === 'android' ? androidQrScanner(tauri.barcodeScanner) : cameraQrScanner(tauri.camera),
    // Android's updates come from where it was installed from.
    ...(kind === 'desktop' ? { updater: tauri.updater } : {}),
  };
}
