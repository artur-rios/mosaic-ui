import type { SecureStorage } from '@mosaic/core';

import { SecureStorageFailedError, SecureStorageUnavailableError } from '../errors';

// A browser has no OS keychain. The web version keeps its secrets in IndexedDB, each one encrypted with AES-GCM
// by a key the browser made non-extractable (FR-VK-08: "in the browser, wrapped by a non-extractable key"): the
// page can use the key but never read it, so the stored records are useless without this origin's browser
// profile. Nothing secret goes to localStorage.

const DATABASE = 'mosaic-secure-storage';
const KEYS = 'keys';
const SECRETS = 'secrets';
const WRAPPING_KEY = 'wrapping-key';
const IV_BYTES = 12;

interface SecretRecord {
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
}

export interface WebSecureStorageOptions {
  indexedDB: IDBFactory | undefined;
  subtle: SubtleCrypto | undefined;
}

function settle<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(new SecureStorageFailedError({ cause: request.error }));
    };
  });
}

function openDatabase(indexedDB: IDBFactory): Promise<IDBDatabase> {
  const request = indexedDB.open(DATABASE, 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore(KEYS);
    request.result.createObjectStore(SECRETS);
  };
  return settle(request);
}

export class WebSecureStorage implements SecureStorage {
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder();

  private constructor(
    private readonly database: IDBDatabase,
    private readonly subtle: SubtleCrypto,
    private readonly key: CryptoKey,
  ) {}

  /** Opens the storage, making its non-extractable key the first time. */
  static async open({ indexedDB, subtle }: WebSecureStorageOptions): Promise<WebSecureStorage> {
    if (indexedDB === undefined || subtle === undefined) {
      throw new SecureStorageUnavailableError();
    }
    const database = await openDatabase(indexedDB);
    const stored = await settle<unknown>(database.transaction(KEYS).objectStore(KEYS).get(WRAPPING_KEY));
    if (stored instanceof CryptoKey) {
      return new WebSecureStorage(database, subtle, stored);
    }
    const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await settle(database.transaction(KEYS, 'readwrite').objectStore(KEYS).put(key, WRAPPING_KEY));
    return new WebSecureStorage(database, subtle, key);
  }

  async get(name: string): Promise<string | null> {
    const record = await settle(this.secrets('readonly').get(name) as IDBRequest<SecretRecord | undefined>);
    if (record === undefined) {
      return null;
    }
    try {
      // The name is the additional data: a record copied under another name does not decrypt.
      const plaintext = await this.subtle.decrypt(
        { name: 'AES-GCM', iv: record.iv, additionalData: this.encoder.encode(name) },
        this.key,
        record.ciphertext,
      );
      return this.decoder.decode(plaintext);
    } catch (error) {
      throw new SecureStorageFailedError({ cause: error });
    }
  }

  async set(name: string, secret: string): Promise<void> {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const ciphertext = await this.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: this.encoder.encode(name) },
      this.key,
      this.encoder.encode(secret),
    );
    const record: SecretRecord = { iv, ciphertext };
    await settle(this.secrets('readwrite').put(record, name));
  }

  async delete(name: string): Promise<boolean> {
    const store = this.secrets('readwrite');
    const count = await settle(store.count(name));
    if (count === 0) {
      return false;
    }
    await settle(store.delete(name));
    return true;
  }

  private secrets(mode: IDBTransactionMode): IDBObjectStore {
    return this.database.transaction(SECRETS, mode).objectStore(SECRETS);
  }
}
