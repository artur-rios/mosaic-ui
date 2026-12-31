import { describe, expect, it, vi } from 'vitest';

import { BrowserStorageUnavailableError, SecureStorageUnavailableError } from '../errors';
import { QrScanError } from '../qr-scanner';
import { OpfsVaultStore } from './opfs-vault-store';
import { FakeDirectoryHandle } from './testing/fake-opfs';
import { downloadFile, downloadVaultFile } from './download-file';
import { browserStorage, createWebPlatform, SESSION_LOCK_NAME, type BrowserLocks } from './web-platform';
import { WebNotifier } from './web-notifier';

describe('createWebPlatform', () => {
  it("given a browser with OPFS, when the vault store is opened, then it keeps the vault's files under vault/", async () => {
    // Arrange
    const root = new FakeDirectoryHandle();
    const persisted: boolean[] = [];
    const platform = createWebPlatform({
      storage: {
        getDirectory: () => Promise.resolve(root),
        persist: () => {
          persisted.push(true);
          return Promise.resolve(true);
        },
      },
    });

    // Act
    const vault = await platform.openVaultStore();
    await vault.write('note.md', new Uint8Array([1]));

    // Assert
    expect(platform.kind).toBe('web');
    expect(vault).toBeInstanceOf(OpfsVaultStore);
    expect([...root.children.keys()]).toEqual(['vault']);
    expect(persisted).toEqual([true]);
  });

  it('given a browser that asks the User before keeping the data (Firefox), when the vault store is opened, then it opens without waiting for the answer', async () => {
    // Arrange
    const root = new FakeDirectoryHandle();
    const platform = createWebPlatform({
      storage: { getDirectory: () => Promise.resolve(root), persist: () => new Promise<boolean>(() => undefined) },
    });

    // Act
    const vault = await platform.openVaultStore();

    // Assert
    expect(vault).toBeInstanceOf(OpfsVaultStore);
  });

  it('given a browser that refuses to keep the data, when the vault store is opened, then it opens all the same', async () => {
    // Arrange
    const root = new FakeDirectoryHandle();
    const platform = createWebPlatform({
      storage: { getDirectory: () => Promise.resolve(root), persist: () => Promise.reject(new Error('refused')) },
    });

    // Act
    const vault = await platform.openVaultStore();

    // Assert
    expect(vault).toBeInstanceOf(OpfsVaultStore);
  });

  it("given a browser with OPFS, when the Trash area is opened, then it keeps its files under trash/, beside the vault's and outside it (UC-50)", async () => {
    // Arrange
    const root = new FakeDirectoryHandle();
    const platform = createWebPlatform({
      storage: { getDirectory: () => Promise.resolve(root), persist: () => Promise.resolve(true) },
    });

    // Act
    const trash = await platform.openTrashStore();
    await trash.write('0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90', new Uint8Array([1]));
    const vault = await platform.openVaultStore();

    // Assert
    expect(trash).toBeInstanceOf(OpfsVaultStore);
    expect([...root.children.keys()].sort()).toEqual(['trash', 'vault']);
    expect(await vault.list()).toEqual([]);
  });

  it('given a browser without OPFS, when the Trash area is opened, then says the browser cannot keep files', async () => {
    // Arrange
    const platform = createWebPlatform({ storage: undefined });

    // Act
    const act = platform.openTrashStore();

    // Assert
    await expect(act).rejects.toThrow(BrowserStorageUnavailableError);
  });

  it('given a browser without OPFS, when the vault store is opened, then says the browser cannot keep files', async () => {
    // Arrange
    const platform = createWebPlatform({ storage: undefined });

    // Act
    const act = platform.openVaultStore();

    // Assert
    await expect(act).rejects.toThrow(BrowserStorageUnavailableError);
  });

  it('given a browser without IndexedDB, when secure storage is opened, then says there is none', async () => {
    // Arrange
    const platform = createWebPlatform({ storage: undefined, indexedDB: undefined });

    // Act
    const act = platform.openSecureStorage();

    // Assert
    await expect(act).rejects.toThrow(SecureStorageUnavailableError);
  });

  it("given a browser, when composed, then notifies through the browser's notifications", () => {
    // Act
    const platform = createWebPlatform({ storage: undefined });

    // Assert
    expect(platform.notifier).toBeInstanceOf(WebNotifier);
  });
});

describe('createWebPlatform: Dropbox (UC-57)', () => {
  it('given the page, when composed, then Dropbox is connected through its page and a redirect back, and without one not at all', () => {
    // Arrange
    const page = {
      origin: 'https://mosaic.example.net',
      storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
      assign: () => undefined,
    };

    // Act
    const withPage = createWebPlatform({ storage: undefined, dropbox: page }).dropboxAuthorization;
    const without = createWebPlatform({ storage: undefined }).dropboxAuthorization;

    // Assert
    expect(withPage).toMatchObject({ kind: 'redirect', origin: 'https://mosaic.example.net' });
    expect(without).toBeUndefined();
  });
});

describe('createWebPlatform: Google sign-in', () => {
  const google = {
    origin: 'https://mosaic.example.net',
    storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    assign: () => undefined,
  };
  const clients = { webClientId: 'web-client', desktopClientId: 'desktop-client', desktopClientSecret: 'secret' };

  it('given a web client, when composed, then signs in to Google through a redirect', () => {
    // Act
    const identity = createWebPlatform({ storage: undefined, google }).googleIdentity?.(clients);

    // Assert
    expect(identity?.kind).toBe('redirect');
  });

  it('given no web client, or no page to redirect, when composed, then there is no Google sign-in', () => {
    // Act
    const noClient = createWebPlatform({ storage: undefined, google }).googleIdentity?.({
      ...clients,
      webClientId: null,
    });
    const noPage = createWebPlatform({ storage: undefined }).googleIdentity?.(clients);

    // Assert
    expect(noClient).toBeNull();
    expect(noPage).toBeNull();
  });
});

describe('browserStorage', () => {
  it('given a storage manager with OPFS, when read, then answers it', () => {
    // Arrange
    const storage = {
      getDirectory: () => Promise.resolve(new FakeDirectoryHandle()),
      persist: () => Promise.resolve(true),
    };

    // Act
    const found = browserStorage({ storage });

    // Assert
    expect(found).toBe(storage);
  });

  it('given no storage manager or one without OPFS, when read, then answers undefined', () => {
    // Act
    const missing = browserStorage({});
    const old = browserStorage({ storage: { persist: () => Promise.resolve(true) } });

    // Assert
    expect(missing).toBeUndefined();
    expect(old).toBeUndefined();
  });
});

describe('createWebPlatform: renewing the session (UC-05)', () => {
  it("given the browser's locks, when a renewal runs, then it holds the lock every tab of the origin takes", async () => {
    // Arrange
    const request = vi.fn((_name: string, callback: () => Promise<unknown>) => callback());
    const platform = createWebPlatform({ storage: undefined, locks: { request } as BrowserLocks });

    // Act
    const result = await platform.sessionLock?.(() => Promise.resolve('renewed'));

    // Assert
    expect(result).toBe('renewed');
    expect(request).toHaveBeenCalledExactlyOnceWith(SESSION_LOCK_NAME, expect.any(Function));
  });

  it('given a page without locks, when the platform is made, then it has no lock and a tab serializes only its own renewals', () => {
    // Act
    const platform = createWebPlatform({ storage: undefined });

    // Assert
    expect(platform.sessionLock).toBeUndefined();
  });

  it('given the web version, when a file of the vault is opened, then it is downloaded (UC-23 AF-03)', () => {
    // Act
    const platform = createWebPlatform({ storage: undefined });

    // Assert
    expect(platform.openVaultFile).toBe(downloadVaultFile);
  });

  it('given the web version, when an image the app made is saved, then it is downloaded (UC-27 step 2)', () => {
    // Act
    const platform = createWebPlatform({ storage: undefined });

    // Assert
    expect(platform.saveFile).toBe(downloadFile);
  });

  it("given the browser's camera, when the pairing QR code is read, then it is through it; without one there is no scanner (UC-11 step 3)", async () => {
    // Arrange
    const getUserMedia = vi.fn(() => Promise.reject(new DOMException('no camera', 'NotFoundError')));
    const camera = {
      mediaDevices: { getUserMedia },
      createVideo: () => ({}) as never,
      createCanvas: () => ({}) as never,
      pause: () => Promise.resolve(),
      decoder: () => Promise.resolve(() => null),
    };

    // Act
    const failed = await createWebPlatform({ storage: undefined, camera })
      .qrScanner?.read({ signal: new AbortController().signal, onPicture: () => undefined })
      .catch((error: unknown) => error);
    const without = createWebPlatform({ storage: undefined });

    // Assert
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(failed).toBeInstanceOf(QrScanError);
    expect((failed as QrScanError).problem).toBe('no-camera');
    expect(without.qrScanner).toBeUndefined();
  });
});
