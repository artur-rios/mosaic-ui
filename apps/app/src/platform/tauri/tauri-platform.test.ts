// @vitest-environment node
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRecordStore, VaultFolderGoneError } from '@mosaic/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { QrScanError } from '../qr-scanner';
import { SafVaultStore } from './saf-vault-store';
import { TauriFsVaultStore } from './tauri-fs-vault-store';
import { TauriNotifier, TauriReminderScheduler } from './tauri-notifier';
import { createTauriPlatform, VAULT_FOLDER_KEY, type TauriModules } from './tauri-platform';
import { TauriSecureStorage } from './tauri-secure-storage';
import {
  fakeRemoteFolderCommands,
  fakeSafPlugin,
  fakeSqlCommands,
  fakeVaultFolderCommands,
} from './testing/fake-tauri';
import { nodeFsApi } from './testing/node-fs-api';

const folders: string[] = [];

afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

async function modules(overrides: Partial<TauriModules> = {}): Promise<TauriModules> {
  const appData = await mkdtemp(join(tmpdir(), 'mosaic-app-data-'));
  const home = await mkdtemp(join(tmpdir(), 'mosaic-home-'));
  folders.push(appData, home);
  const preferences = new Map<string, string>();
  return {
    invoke: fakeVaultFolderCommands(fakeSqlCommands().invoke),
    fs: nodeFsApi(),
    appDataDir: () => Promise.resolve(appData),
    documentDir: () => Promise.resolve(join(home, 'Documents')),
    homeDir: () => Promise.resolve(home),
    notification: {
      isPermissionGranted: () => Promise.resolve(true),
      requestPermission: () => Promise.resolve('granted'),
      sendNotification: () => undefined,
      cancel: () => Promise.resolve(),
      scheduleAt: () => ({}) as never,
    },
    fetch: () => Promise.resolve(new Response('{}')),
    updater: { check: () => Promise.resolve(null) },
    saveDialog: () => Promise.resolve(null),
    writeChosenFile: () => Promise.resolve(),
    watch: () => Promise.resolve(() => undefined),
    barcodeScanner: {
      checkPermissions: () => Promise.resolve('granted'),
      requestPermissions: () => Promise.resolve('granted'),
      scan: () => Promise.resolve({ content: 'read by the plugin' }),
      cancel: () => Promise.resolve(),
    },
    // A web view without a camera API: the scanner that reads through it says so.
    camera: {
      mediaDevices: undefined,
      createVideo: () => ({}) as never,
      createCanvas: () => ({}) as never,
      pause: () => Promise.resolve(),
      decoder: () => Promise.resolve(() => null),
    },
    preferences: {
      getItem: (key) => preferences.get(key) ?? null,
      setItem: (key, value) => preferences.set(key, value),
    },
    ...overrides,
  };
}

describe('createTauriPlatform', () => {
  it('given the desktop apps, when the vault store is opened, then it is the Mosaic folder made in the Documents folder (UC-18)', async () => {
    // Arrange
    const tauri = await modules();
    const documents = await tauri.documentDir();
    const platform = createTauriPlatform('desktop', tauri);
    await platform.vaultFolders?.useDefault();

    // Act
    const vault = await platform.openVaultStore();
    const made = await stat(join(documents, 'Mosaic'));
    await vault.write('Projects/note.md', new Uint8Array([1]));

    // Assert
    expect(platform.kind).toBe('desktop');
    expect(made.isDirectory()).toBe(true);
    expect(vault).toBeInstanceOf(TauriFsVaultStore);
    expect(await readFile(join(documents, 'Mosaic', 'Projects', 'note.md'))).toEqual(Buffer.from([1]));
  });

  it('given a desktop without a Documents folder the system names, when the vault store is opened, then it is Documents/Mosaic in the home folder', async () => {
    // Arrange
    const tauri = await modules({ documentDir: () => Promise.reject(new Error('unknown path')) });
    const platform = createTauriPlatform('desktop', tauri);
    await platform.vaultFolders?.useDefault();

    // Act
    const vault = await platform.openVaultStore();
    await vault.write('note.md', new Uint8Array([2]));

    // Assert
    expect(await readFile(join(await tauri.homeDir(), 'Documents', 'Mosaic', 'note.md'))).toEqual(Buffer.from([2]));
  });

  it('given the desktop vault folder gone, when the vault store is opened and written, then it is not made again: the write fails as gone (UC-17 AF-03)', async () => {
    // Arrange
    const tauri = await modules();
    const documents = await tauri.documentDir();
    const platform = createTauriPlatform('desktop', tauri);
    await platform.vaultFolders?.useDefault();
    await rm(join(documents, 'Mosaic'), { recursive: true });

    // Act
    const vault = await platform.openVaultStore();
    const write = vault.write('note.md', new Uint8Array([3]));

    // Assert
    await expect(write).rejects.toBeInstanceOf(VaultFolderGoneError);
    expect(await vault.folderState?.()).toBe('missing');
    await expect(stat(join(documents, 'Mosaic'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('given Android with a vault folder picked, when the vault store is opened, then it goes through the SAF plugin', async () => {
    // Arrange
    const tauri = await modules();
    tauri.preferences.setItem(VAULT_FOLDER_KEY, 'content://tree/primary%3AVault');
    const platform = createTauriPlatform('android', tauri);

    // Act
    const vault = await platform.openVaultStore();

    // Assert
    expect(vault).toBeInstanceOf(SafVaultStore);
  });

  it("given Android with no folder picked yet, when the vault store is opened, then it is the app's own storage", async () => {
    // Arrange
    const tauri = await modules();
    const platform = createTauriPlatform('android', tauri);

    // Act
    const vault = await platform.openVaultStore();
    await vault.write('note.md', new Uint8Array([3]));

    // Assert
    expect(vault).toBeInstanceOf(TauriFsVaultStore);
    expect(await readFile(join(await tauri.appDataDir(), 'vault', 'note.md'))).toEqual(Buffer.from([3]));
  });

  it.each([
    ['the desktop apps', 'desktop' as const, null],
    ['Android with no folder picked', 'android' as const, null],
    ['Android with a vault folder picked', 'android' as const, 'content://tree/primary%3AVault'],
  ])(
    "given %s, when the Trash area is opened, then it is trash in the app's own data folder, outside the vault folder (UC-50)",
    async (_case, kind, picked) => {
      // Arrange
      const tauri = await modules();
      if (picked !== null) {
        tauri.preferences.setItem(VAULT_FOLDER_KEY, picked);
      }
      const platform = createTauriPlatform(kind, tauri);

      // Act
      const trash = await platform.openTrashStore();
      await trash.write('0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90', new Uint8Array([4]));

      // Assert
      expect(trash).toBeInstanceOf(TauriFsVaultStore);
      expect(await readFile(join(await tauri.appDataDir(), 'trash', '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90'))).toEqual(
        Buffer.from([4]),
      );
    },
  );

  it('given the installed apps, when composed, then use the SQL plugin, the keychain and system notifications', async () => {
    // Arrange
    const platform = createTauriPlatform('desktop', await modules());

    // Act
    const store = createRecordStore(await platform.openSqlExecutor());
    const secrets = await platform.openSecureStorage();

    // Assert
    expect((await store.migrate()).applied).toBeGreaterThan(0);
    expect(secrets).toBeInstanceOf(TauriSecureStorage);
    expect(platform.notifier).toBeInstanceOf(TauriNotifier);
  });

  it('given a request to a server, when sent, then goes through the HTTP plugin without following redirects', async () => {
    // Arrange
    const fetch = vi.fn<TauriModules['fetch']>(() => Promise.resolve(new Response('{}')));
    const platform = createTauriPlatform('desktop', await modules({ fetch }));

    // Act
    await platform.fetch?.('https://api.example.com/api/about', { method: 'GET', redirect: 'error' });

    // Assert
    expect(fetch).toHaveBeenCalledWith('https://api.example.com/api/about', {
      method: 'GET',
      redirect: 'error',
      maxRedirections: 0,
    });
  });

  it('given the desktop client, when the desktop apps are composed, then they sign in to Google in the system browser', async () => {
    // Arrange
    const tauri = await modules();
    const clients = { webClientId: 'web-client', desktopClientId: 'desktop-client', desktopClientSecret: 'secret' };

    // Act
    const desktop = createTauriPlatform('desktop', tauri).googleIdentity?.(clients);
    const withoutSecret = createTauriPlatform('desktop', tauri).googleIdentity?.({
      ...clients,
      desktopClientSecret: null,
    });

    // Assert
    expect(desktop?.kind).toBe('prompt');
    expect(withoutSecret).toBeNull();
  });

  it('given the web client, when Android is composed, then it signs in to Google through Credential Manager', async () => {
    // Arrange
    const invoke = vi.fn(() => Promise.resolve({ idToken: 'google.id.token' }));
    const tauri = await modules({ invoke });
    const clients = { webClientId: 'web-client', desktopClientId: null, desktopClientSecret: null };

    // Act
    const android = createTauriPlatform('android', tauri).googleIdentity?.(clients);
    const token = android?.kind === 'prompt' ? await android.obtainIdToken('nonce') : null;
    const withoutClient = createTauriPlatform('android', tauri).googleIdentity?.({ ...clients, webClientId: null });

    // Assert
    expect(token).toBe('google.id.token');
    expect(invoke).toHaveBeenCalledWith('plugin:mosaic-google|sign_in', {
      serverClientId: 'web-client',
      nonce: 'nonce',
    });
    expect(withoutClient).toBeNull();
  });

  it.each(['desktop', 'android'] as const)(
    'given the %s app, when Dropbox is connected, then the shell opens its page and answers the redirect (UC-57)',
    async (kind) => {
      // Arrange
      const invoke = vi.fn(() => Promise.resolve('code=c&state=s'));
      const tauri = await modules({ invoke });

      // Act
      const authorization = createTauriPlatform(kind, tauri).dropboxAuthorization;
      const query =
        authorization?.kind === 'prompt'
          ? await authorization.authorize('https://www.dropbox.com/oauth2/authorize?a=b')
          : null;

      // Assert
      expect(query).toBe('code=c&state=s');
      expect(invoke).toHaveBeenCalledWith('dropbox_authorize', {
        authorizationUrl: 'https://www.dropbox.com/oauth2/authorize?a=b',
      });
    },
  );

  it('given the desktop apps, when composed, then have the updater, and Android has none', async () => {
    // Arrange
    const tauri = await modules();

    // Act
    const desktop = createTauriPlatform('desktop', tauri);
    const android = createTauriPlatform('android', tauri);

    // Assert
    expect(desktop.updater).toBe(tauri.updater);
    expect(android.updater).toBeUndefined();
  });

  it.each([
    ['desktop', 'open_vault_file'],
    ['android', 'plugin:mosaic-vault|open_file'],
  ] as const)(
    'given the %s app, when a file of the vault is opened, then the shell is asked to open it (UC-23 AF-03)',
    async (kind, command) => {
      // Arrange
      const invoke = vi.fn(() => Promise.resolve(null));
      const platform = createTauriPlatform(kind, await modules({ invoke }));
      if (kind === 'desktop') {
        await platform.vaultFolders?.useDefault();
      }
      const vault = await platform.openVaultStore();
      await vault.write('data.zip', new Uint8Array([1]));

      // Act
      await platform.openVaultFile?.(vault, 'data.zip');

      // Assert
      expect(invoke).toHaveBeenCalledWith(command, expect.any(Object));
    },
  );

  it.each(['desktop', 'android'] as const)(
    'given the %s app, when an image the app made is saved, then it is written where the save dialog says (UC-27 step 2)',
    async (kind) => {
      // Arrange
      const written: { path: string; data: Uint8Array }[] = [];
      const platform = createTauriPlatform(
        kind,
        await modules({
          saveDialog: () => Promise.resolve('/home/ada/Pictures/Plan.png'),
          writeChosenFile: (path, data) => {
            written.push({ path, data });
            return Promise.resolve();
          },
        }),
      );

      // Act
      const saved = await platform.saveFile?.({ name: 'Plan.png', bytes: new Uint8Array([1]), mediaType: 'image/png' });

      // Assert
      expect(saved).toBe(true);
      expect(written).toEqual([{ path: '/home/ada/Pictures/Plan.png', data: new Uint8Array([1]) }]);
    },
  );

  it("given Android, when the pairing QR code is read, then it is by the barcode scanner plugin, and the desktop apps read it with the web view's camera (UC-11 step 3)", async () => {
    // Arrange
    const tauri = await modules();
    const read = { signal: new AbortController().signal, onPicture: () => undefined };

    // Act
    const android = await createTauriPlatform('android', tauri).qrScanner?.read(read);
    const desktop = await createTauriPlatform('desktop', tauri)
      .qrScanner?.read(read)
      .catch((error: unknown) => error);

    // Assert
    expect(android).toBe('read by the plugin');
    expect(desktop).toBeInstanceOf(QrScanError);
    expect((desktop as QrScanError).problem).toBe('unsupported');
  });

  it('given Android, when composed, then it schedules reminders with the system, and the desktop apps notify them while they run (UC-41)', async () => {
    // Arrange
    const tauri = await modules();

    // Act
    const android = createTauriPlatform('android', tauri);
    const desktop = createTauriPlatform('desktop', tauri);

    // Assert
    expect(android.reminderScheduler).toBeInstanceOf(TauriReminderScheduler);
    expect(desktop.reminderScheduler).toBeUndefined();
  });
});

describe('createTauriPlatform: choosing the vault folder (UC-54 step 2, AF-02)', () => {
  it('given the desktop apps, when the default folder is used, then it is Documents/Mosaic, made, and the vault opens there', async () => {
    // Arrange
    const invoke = fakeVaultFolderCommands(fakeSqlCommands().invoke, { kept: '/somewhere/before' });
    const tauri = await modules({ invoke });
    const documents = await tauri.documentDir();
    const platform = createTauriPlatform('desktop', tauri);

    // Act
    const choice = await platform.vaultFolders?.useDefault();
    const vault = await platform.openVaultStore();
    await vault.write('note.md', new Uint8Array([5]));

    // Assert
    expect(await platform.vaultFolders?.defaultFolder()).toBe(join(documents, 'Mosaic'));
    expect(choice).toEqual({ kind: 'chosen', folder: join(documents, 'Mosaic') });
    expect(invoke.kept()).toBeNull();
    expect(await readFile(join(documents, 'Mosaic', 'note.md'))).toEqual(Buffer.from([5]));
  });

  it('given the desktop apps, when the default folder cannot be written, then it is unusable (AF-02)', async () => {
    // Arrange
    const tauri = await modules();
    tauri.fs = { ...tauri.fs, writeFile: () => Promise.reject(new Error('read-only file system')) };
    const platform = createTauriPlatform('desktop', tauri);

    // Act
    const choice = await platform.vaultFolders?.useDefault();

    // Assert
    expect(choice).toEqual({ kind: 'unusable', folder: join(await tauri.documentDir(), 'Mosaic') });
  });

  it('given the desktop apps, when another folder is picked in the dialog, then the vault opens in it', async () => {
    // Arrange
    const tauri = await modules();
    const picked = await mkdtemp(join(tmpdir(), 'mosaic-picked-'));
    folders.push(picked);
    tauri.invoke = fakeVaultFolderCommands(fakeSqlCommands().invoke, { picked: { kind: 'chosen', folder: picked } });
    const platform = createTauriPlatform('desktop', tauri);

    // Act
    const choice = await platform.vaultFolders?.choose();
    const vault = await platform.openVaultStore();
    await vault.write('Obsidian note.md', new Uint8Array([6]));

    // Assert
    expect(choice).toEqual({ kind: 'chosen', folder: picked });
    expect(await readFile(join(picked, 'Obsidian note.md'))).toEqual(Buffer.from([6]));
  });

  it.each([
    [
      { kind: 'unusable', folder: '/mnt/cdrom' },
      { kind: 'unusable', folder: '/mnt/cdrom' },
    ],
    [{ kind: 'unusable' }, { kind: 'unusable', folder: null }],
    [{ kind: 'cancelled' }, { kind: 'cancelled' }],
  ])('given the shell answering %j, when another folder is picked, then answers %j', async (answer, expected) => {
    // Arrange
    const tauri = await modules({ invoke: fakeVaultFolderCommands(fakeSqlCommands().invoke, { picked: answer }) });
    const platform = createTauriPlatform('desktop', tauri);

    // Act
    const choice = await platform.vaultFolders?.choose();

    // Assert
    expect(choice).toEqual(expected);
  });

  it('given Android, when a folder is picked and can be read and written, then it is kept and the vault opens there', async () => {
    // Arrange
    const folder = 'content://tree/primary%3AVault';
    const tauri = await modules({ invoke: fakeSafPlugin(folder) });
    const platform = createTauriPlatform('android', tauri);

    // Act
    const choice = await platform.vaultFolders?.choose();

    // Assert
    expect(choice).toEqual({ kind: 'chosen', folder });
    expect(tauri.preferences.getItem(VAULT_FOLDER_KEY)).toBe(folder);
    expect(await platform.openVaultStore()).toBeInstanceOf(SafVaultStore);
  });

  it('given Android, when the folder picked cannot be written, then it is unusable and not kept (AF-02)', async () => {
    // Arrange: the plugin was given no permission for the folder it picked.
    const tauri = await modules({ invoke: fakeSafPlugin('content://tree/other', 'content://tree/primary%3AVault') });
    const platform = createTauriPlatform('android', tauri);

    // Act
    const choice = await platform.vaultFolders?.choose();

    // Assert
    expect(choice).toEqual({ kind: 'unusable', folder: null });
    expect(tauri.preferences.getItem(VAULT_FOLDER_KEY)).toBeNull();
  });

  it("given Android, when the picker is cancelled, then nothing is kept; and the app's own storage is the default", async () => {
    // Arrange
    const tauri = await modules({ invoke: fakeSafPlugin('content://tree/x', null) });
    const platform = createTauriPlatform('android', tauri);

    // Act
    const cancelled = await platform.vaultFolders?.choose();
    const chosen = await platform.vaultFolders?.useDefault();

    // Assert
    expect(cancelled).toEqual({ kind: 'cancelled' });
    expect(chosen).toEqual({ kind: 'chosen', folder: "Mosaic's own storage on this device" });
    expect(await platform.vaultFolders?.defaultFolder()).toBe("Mosaic's own storage on this device");
    expect(await platform.openVaultStore()).toBeInstanceOf(TauriFsVaultStore);
  });
});

describe('createTauriPlatform: the folder to sync through (UC-56 step 1)', () => {
  async function pickRemote(prepare: (folder: string) => Promise<void> = () => Promise.resolve()) {
    const tauri = await modules();
    const remote = await mkdtemp(join(tmpdir(), 'mosaic-remote-'));
    folders.push(remote);
    await prepare(remote);
    const invoke = fakeRemoteFolderCommands(fakeVaultFolderCommands(fakeSqlCommands().invoke), {
      picked: { kind: 'chosen', folder: remote },
    });
    tauri.invoke = invoke;
    const platform = createTauriPlatform('desktop', tauri);
    return { platform, remote, invoke, documents: await tauri.documentDir() };
  }

  it('given an empty folder picked, when chosen, then it is a new remote, the vault folder named to the shell, and nothing left in it', async () => {
    // Arrange
    const { platform, remote, invoke, documents } = await pickRemote();

    // Act
    const choice = await platform.remoteFolders?.choose();

    // Assert
    expect(choice).toEqual({ kind: 'chosen', folder: remote, contents: 'empty' });
    expect(invoke.vaultNamed()).toBe(join(documents, 'Mosaic'));
    expect(invoke.kept()).toBe(remote);
  });

  it('given a folder holding other files, when chosen, then it is refused as not empty and forgotten', async () => {
    // Arrange
    const { platform, remote, invoke } = await pickRemote((folder) =>
      writeFile(join(folder, 'Report.docx'), new Uint8Array([1])),
    );

    // Act
    const choice = await platform.remoteFolders?.choose();

    // Assert
    expect(choice).toEqual({ kind: 'not-empty', folder: remote });
    expect(invoke.kept()).toBeNull();
  });

  it.each([
    [
      { kind: 'overlaps', folder: '/home/ada/Documents' },
      { kind: 'overlaps', folder: '/home/ada/Documents' },
    ],
    [{ kind: 'unusable' }, { kind: 'unusable', folder: null }],
    [{ kind: 'cancelled' }, { kind: 'cancelled' }],
  ])('given the shell answering %j, when chosen, then answers %j', async (answer, expected) => {
    // Arrange
    const tauri = await modules({
      invoke: fakeRemoteFolderCommands(fakeVaultFolderCommands(fakeSqlCommands().invoke), { picked: answer }),
    });
    const platform = createTauriPlatform('desktop', tauri);

    // Act
    const choice = await platform.remoteFolders?.choose();

    // Assert
    expect(choice).toEqual(expected);
  });

  it("given the folder kept, when opened and watched, then its files are read there and the watcher is the plugin's", async () => {
    // Arrange
    const watched: string[] = [];
    const tauri = await modules({
      watch: (path) => {
        watched.push(path);
        return Promise.resolve(() => undefined);
      },
    });
    const remote = await mkdtemp(join(tmpdir(), 'mosaic-remote-'));
    folders.push(remote);
    await writeFile(join(remote, 'vault-file'), new Uint8Array([7]));
    const platform = createTauriPlatform('desktop', tauri);

    // Act
    const files = platform.remoteFolders?.open(remote);
    await platform.remoteFolders?.watch(remote, () => undefined);

    // Assert
    expect(await files?.read('vault-file')).toEqual(new Uint8Array([7]));
    expect(watched).toEqual([remote]);
  });

  it('given Android, when composed, then it offers no folder to sync through (FR-RM-02)', async () => {
    // Act
    const platform = createTauriPlatform('android', await modules());

    // Assert
    expect(platform.remoteFolders).toBeUndefined();
  });
});
