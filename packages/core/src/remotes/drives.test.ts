import { describe, expect, it } from 'vitest';

import { NotAvailableYetError } from '../errors';
import { DropboxRemote } from './dropbox/dropbox-remote';
import { OneDriveRemote } from './onedrive/onedrive-remote';
import type { Remote } from './remote';
import { sampleEnvelope, sampleEnvelopes, sampleVault } from '../testing/sample-vault';

const calls: [string, (remote: Remote) => Promise<unknown>][] = [
  ['listChanges', (remote) => remote.listChanges(null)],
  ['getItem', (remote) => remote.getItem('item')],
  [
    'putItem',
    (remote) =>
      remote.putItem({
        itemId: 'item',
        baseRevision: null,
        contentKeyId: 'key',
        deviceId: 'device',
        trashedAt: null,
        signature: new Uint8Array(),
        content: new Uint8Array(),
      }),
  ],
  ['deleteItem', (remote) => remote.deleteItem('item')],
  ['createVault', (remote) => remote.createVault(sampleVault())],
  ['getEnvelopes', (remote) => remote.getEnvelopes()],
  ['putEnvelopes', (remote) => remote.putEnvelopes(sampleEnvelopes())],
  ['replacePassphraseEnvelope', (remote) => remote.replacePassphraseEnvelope(sampleEnvelope(2), sampleEnvelope(1))],
  ['listContentKeys', (remote) => remote.listContentKeys()],
  ['putContentKey', (remote) => remote.putContentKey({ keyId: 'key', kind: 'Project', wrappedKey: new Uint8Array() })],
  ['deleteContentKey', (remote) => remote.deleteContentKey('key')],
  ['listDevices', (remote) => remote.listDevices()],
  ['removeDevice', (remote) => remote.removeDevice('device')],
];

describe.each<[string, () => Remote, string, string, string]>([
  ['DropboxRemote', () => new DropboxRemote(), 'dropbox', 'UC-57', 'Syncing through Dropbox'],
  ['OneDriveRemote', () => new OneDriveRemote(), 'onedrive', 'UC-58', 'Syncing through OneDrive'],
])('%s', (_name, create, kind, useCase, feature) => {
  it(`given the skeleton, when asked, then is of the ${kind} kind`, () => {
    // Act
    const remote = create();

    // Assert
    expect(remote.kind).toBe(kind);
  });

  it.each(calls)(
    `given the skeleton, when calling %s, then fails as not available yet, naming ${useCase}`,
    async (_method, call) => {
      // Act
      const act = call(create());

      // Assert
      await expect(act).rejects.toThrow(NotAvailableYetError);
      await expect(act).rejects.toMatchObject({
        useCase,
        message: `${feature} is not available yet: it comes with ${useCase}.`,
      });
    },
  );
});
