// @vitest-environment node
import { describeSecureStorageContract } from '@mosaic/core/testing';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';

import { SecureStorageFailedError, SecureStorageUnavailableError } from '../errors';
import { WebSecureStorage } from './web-secure-storage';

const subtle = globalThis.crypto.subtle;

describeSecureStorageContract('WebSecureStorage', () => WebSecureStorage.open({ indexedDB: new IDBFactory(), subtle }));

async function readAll(factory: IDBFactory, store: string): Promise<unknown[]> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open('mosaic-secure-storage');
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(new Error('open failed'));
    };
  });
  const values = await new Promise<unknown[]>((resolve) => {
    const request = database.transaction(store).objectStore(store).getAll();
    request.onsuccess = () => {
      resolve(request.result);
    };
  });
  database.close();
  return values;
}

describe('WebSecureStorage', () => {
  it('given a stored secret, when the database is read, then holds neither the secret nor an extractable key', async () => {
    // Arrange
    const indexedDB = new IDBFactory();
    const storage = await WebSecureStorage.open({ indexedDB, subtle });

    // Act
    await storage.set('vault-key', 'the-unlocked-vault-key');

    // Assert
    const secrets = JSON.stringify(await readAll(indexedDB, 'secrets'), (_key, value: unknown) =>
      value instanceof Uint8Array ? Array.from(value) : value,
    );
    expect(secrets).not.toContain('the-unlocked-vault-key');
    const [key] = (await readAll(indexedDB, 'keys')) as CryptoKey[];
    expect(key?.extractable).toBe(false);
    expect(key?.usages.toSorted()).toEqual(['decrypt', 'encrypt']);
  });

  it('given secrets stored before, when opened again, then reads them with the same key', async () => {
    // Arrange
    const indexedDB = new IDBFactory();
    await (await WebSecureStorage.open({ indexedDB, subtle })).set('device-session', 'renewal');

    // Act
    const reopened = await WebSecureStorage.open({ indexedDB, subtle });

    // Assert
    expect(await reopened.get('device-session')).toBe('renewal');
  });

  it('given a secret moved under another name, when read, then fails rather than answer it', async () => {
    // Arrange
    const indexedDB = new IDBFactory();
    const storage = await WebSecureStorage.open({ indexedDB, subtle });
    await storage.set('vault-key', 'secret');
    const [record] = await readAll(indexedDB, 'secrets');
    await new Promise<void>((resolve) => {
      const request = indexedDB.open('mosaic-secure-storage');
      request.onsuccess = () => {
        const transaction = request.result.transaction('secrets', 'readwrite');
        transaction.objectStore('secrets').put(record, 'device-session');
        transaction.oncomplete = () => {
          request.result.close();
          resolve();
        };
      };
    });

    // Act
    const act = storage.get('device-session');

    // Assert
    await expect(act).rejects.toThrow(SecureStorageFailedError);
  });

  it('given a browser without IndexedDB, when opened, then says there is no secure storage', async () => {
    // Act
    const act = WebSecureStorage.open({ indexedDB: undefined, subtle });

    // Assert
    await expect(act).rejects.toThrow(SecureStorageUnavailableError);
  });

  it('given a browser without WebCrypto, when opened, then says there is no secure storage', async () => {
    // Act
    const act = WebSecureStorage.open({ indexedDB: new IDBFactory(), subtle: undefined });

    // Assert
    await expect(act).rejects.toThrow(SecureStorageUnavailableError);
  });
});
