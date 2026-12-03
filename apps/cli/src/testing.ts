import { createMemoryRecordStore, MemoryVaultStore } from '@mosaic/core/testing';

import type { SecureStorageChoice } from './platform/secure-storage';
import type { Services } from './services';

/** Services over the core's fakes, for the commands' unit tests (the Testing Specification, §3). */
export function createFakeServices(overrides: Partial<Services> = {}): Services {
  return {
    version: '0.1.0',
    serverUrl: 'https://mosaic-api.example.net',
    async openDataFolder() {
      const { store, close } = await createMemoryRecordStore();
      return {
        dataDir: '/home/user/.local/share/mosaic-cli',
        store,
        vault: new MemoryVaultStore(),
        migration: { applied: 1, schemaVersion: 1 },
        close,
      };
    },
    chooseSecureStorage: (): Promise<SecureStorageChoice> =>
      Promise.resolve({ keychain: 'unavailable', backend: 'none', storage: null }),
    ...overrides,
  };
}
