import { noPendingUploads } from '@mosaic/core';
import { createMemoryRecordStore, MemoryVaultStore } from '@mosaic/core/testing';

import type { SecureStorageChoice } from './platform/secure-storage';
import type { Terminal } from './platform/terminal';
import type { Services } from './services';

/** Standard input that is not a terminal and holds nothing. */
const nonInteractiveTerminal: Terminal = {
  interactive: false,
  ask: () => Promise.reject(new Error('A command asked without a terminal.')),
  readStdin: () => Promise.resolve(''),
};

/** Services over the core's fakes, for the commands' unit tests (the Testing Specification, §3). */
export function createFakeServices(overrides: Partial<Services> = {}): Services {
  const services: Services = {
    version: '0.1.0',
    serverUrl: 'https://mosaic-api.example.net',
    // A CLI set up to keep its vault through that server (UC-54), as every command's test but `mosaic init`'s expects.
    keeping: { kind: 'server', url: 'https://mosaic-api.example.net' },
    keepKeeping: () => Promise.resolve(),
    // The same services: a test whose CLI keeps an answer passes its own.
    reload: () => services,
    checkServer: () => Promise.reject(new Error('A server was checked.')),
    devicePlatform: 'Linux',
    // A server whose account endpoints are not expected: the commands that reach them pass their own.
    accounts: null,
    registration: null,
    passwordReset: null,
    sessions: null,
    serverOffer: null,
    billing: null,
    grants: null,
    openUrl: () => Promise.reject(new Error('A browser was opened.')),
    signedIn: null,
    vaultRemote: null,
    pairingHost: null,
    serverAt: () => {
      throw new Error('Another server was reached.');
    },
    projects: { list: () => Promise.resolve([]) },
    pairingGuest: null,
    pairedRemote: null,
    wait: () => Promise.resolve(),
    pendingUploads: noPendingUploads,
    google: null,
    dropbox: null,
    terminal: nonInteractiveTerminal,
    noteInput: {
      editor: null,
      edit: () => Promise.reject(new Error('An editor was opened.')),
      readFile: () => Promise.reject(new Error('A file was read.')),
      readStdin: () => Promise.reject(new Error('Standard input was read.')),
    },
    drawingImages: { render: () => Promise.reject(new Error('An image was drawn.')) },
    diagramImages: { render: () => Promise.reject(new Error('A diagram was drawn.')) },
    outputFiles: { write: () => Promise.reject(new Error('A file was written.')) },
    feedSource: () => ({
      throughServer: false,
      fetch: () => Promise.reject(new Error('A calendar feed was fetched.')),
    }),
    async openDataFolder() {
      const { store, close } = await createMemoryRecordStore();
      return {
        dataDir: '/home/user/.local/share/mosaic-cli',
        store,
        vault: new MemoryVaultStore(),
        trash: new MemoryVaultStore(),
        migration: { applied: 1, schemaVersion: 1 },
        close,
      };
    },
    folderFiles: () => {
      throw new Error('A remote folder was opened.');
    },
    resolveFolder: (typed) => Promise.resolve(typed),
    vaultFolderPath: () => Promise.resolve('/home/user/.local/share/mosaic-cli/vault'),
    chooseSecureStorage: (): Promise<SecureStorageChoice> =>
      Promise.resolve({ keychain: 'unavailable', backend: 'none', storage: null }),
    ...overrides,
  };
  return services;
}
