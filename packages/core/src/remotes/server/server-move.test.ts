import { describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../../accounts/errors';
import { toBase64 } from '../../encoding';
import { VaultNotFoundError } from '../../vault/errors';
import { RemoteItemDeletedError, VaultMovedElsewhereError, VaultMovedError } from '../errors';
import { ServerClient } from './server-client';
import { ServerRemote } from './server-remote';
import { sampleVault } from '../../testing/sample-vault';

const ITEM = '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90';
const KEY = 'a1111111-0000-4000-8000-000000000000';
const DEVICE = 'c3333333-0000-4000-8000-000000000000';
const OLD_LAPTOP = 'd4444444-0000-4000-8000-000000000000';

const MOVED = {
  kind: 'Server',
  address: 'https://mosaic.example.org',
  movedAt: '2026-12-13T12:00:00Z',
  deviceId: DEVICE,
  deviceName: 'Laptop',
};

interface Sent {
  method: string;
  url: string;
  body: string | null;
}

function remoteAnswering(...answers: [number, unknown][]): { remote: ServerRemote; sent: Sent[] } {
  const sent: Sent[] = [];
  const client = new ServerClient({
    baseUrl: 'https://mosaic-api.example.net',
    accessToken: () => Promise.resolve('access-token'),
    fetch: (url, init) => {
      sent.push({ method: init.method ?? 'GET', url, body: typeof init.body === 'string' ? init.body : null });
      const [status, body] = answers.shift() ?? [500, {}];
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    },
  });
  return { remote: new ServerRemote(client), sent };
}

const gone = { data: { moved: MOVED }, errors: ['The vault was moved to another remote. Connect to it there.'] };

describe('ServerRemote and a moved vault (UC-55)', () => {
  it('given a vault not moved, when asked where it went, then there is no move', async () => {
    // Arrange
    const { remote } = remoteAnswering([404, { errors: ['The vault was not moved.'] }]);

    // Act
    const move = await remote.getMove();

    // Assert
    expect(move).toBeNull();
  });

  it('given a move, when it is recorded, then it puts the kind and address and answers the record', async () => {
    // Arrange
    const { remote, sent } = remoteAnswering([200, { data: { moved: MOVED } }]);

    // Act
    const move = await remote.recordMove({ kind: 'Server', address: 'https://mosaic.example.org' });

    // Assert
    expect(sent).toEqual([
      {
        method: 'PUT',
        url: 'https://mosaic-api.example.net/api/vault/move',
        body: JSON.stringify({ kind: 'Server', address: 'https://mosaic.example.org' }),
      },
    ]);
    expect(move).toEqual({ ...MOVED, movedAt: new Date('2026-12-13T12:00:00Z') });
  });

  it('given another move recorded, when this one is recorded, then it is refused with the move that stands', async () => {
    // Arrange
    const { remote } = remoteAnswering([409, { data: { moved: MOVED } }], [200, { data: { moved: MOVED } }]);

    // Act
    const recording = remote.recordMove({ kind: 'Device', address: null });

    // Assert
    await expect(recording).rejects.toBeInstanceOf(VaultMovedElsewhereError);
    await expect(recording).rejects.toMatchObject({ move: { address: 'https://mosaic.example.org' } });
  });

  it.each([
    [404, 'This account has no vault yet. Create it in the Mosaic app.', VaultNotFoundError],
    [403, 'An agent device cannot move the vault. Use a full device.', AgentDeviceRefusedError],
  ])('given a %i, when a move is recorded, then it is refused as it says', async (status, message, error) => {
    // Arrange
    const { remote } = remoteAnswering([status, { errors: [message] }]);

    // Act
    const recording = remote.recordMove({ kind: 'Device', address: null });

    // Assert
    await expect(recording).rejects.toBeInstanceOf(error);
  });

  it('given a moved vault, when the device syncs, then the feed fails with the move', async () => {
    // Arrange
    const { remote } = remoteAnswering([410, gone]);

    // Act
    const listing = remote.listChanges(null);

    // Assert
    await expect(listing).rejects.toBeInstanceOf(VaultMovedError);
    await expect(listing).rejects.toMatchObject({ move: { kind: 'Server', deviceName: 'Laptop' } });
  });

  it('given a moved vault, when an item is uploaded or deleted, then each fails with the move', async () => {
    // Arrange
    const { remote } = remoteAnswering([410, gone], [410, gone]);
    const upload = {
      itemId: ITEM,
      baseRevision: null,
      contentKeyId: KEY,
      deviceId: DEVICE,
      trashedAt: null,
      signature: new Uint8Array(64),
      content: new Uint8Array([1]),
    };

    // Act
    const putting = remote.putItem(upload);
    const deleting = remote.deleteItem(ITEM);

    // Assert
    await expect(putting).rejects.toBeInstanceOf(VaultMovedError);
    await expect(deleting).rejects.toBeInstanceOf(VaultMovedError);
  });

  it('given an item deleted permanently, when it is uploaded, then the 410 is still a deletion', async () => {
    // Arrange
    const { remote } = remoteAnswering([410, { errors: ['The item was deleted permanently.'] }]);

    // Act
    const putting = remote.putItem({
      itemId: ITEM,
      baseRevision: '3',
      contentKeyId: KEY,
      deviceId: DEVICE,
      trashedAt: null,
      signature: new Uint8Array(64),
      content: new Uint8Array([1]),
    });

    // Assert
    await expect(putting).rejects.toBeInstanceOf(RemoteItemDeletedError);
  });

  it('given a vault moved here, when it is created, then the former devices go with it', async () => {
    // Arrange
    const { remote, sent } = remoteAnswering([201, { data: { created: true, contentKeys: 1 } }]);
    const key = new Uint8Array(32).fill(4);

    // Act
    await remote.createVault({
      ...sampleVault(),
      formerDevices: [{ id: OLD_LAPTOP, kind: 'Full', name: 'Laptop', signingPublicKey: key }],
    });

    // Assert
    expect((JSON.parse(sent[0]?.body ?? '') as { formerDevices: unknown }).formerDevices).toEqual([
      { id: OLD_LAPTOP, kind: 'Full', name: 'Laptop', signingPublicKey: toBase64(key) },
    ]);
  });

  it('given a new vault, when it is created, then it carries no former devices', async () => {
    // Arrange
    const { remote, sent } = remoteAnswering([201, { data: { created: true, contentKeys: 1 } }]);

    // Act
    await remote.createVault(sampleVault());

    // Assert
    expect(JSON.parse(sent[0]?.body ?? '')).not.toHaveProperty('formerDevices');
  });

  it("given an account's details, when its storage is read, then it answers the stored bytes and the limits", async () => {
    // Arrange
    const { remote } = remoteAnswering([
      200,
      {
        data: {
          createdAt: '2026-12-01T00:00:00Z',
          plan: null,
          storage: { storedBytes: 10, quotaBytes: 100, itemBytes: 50 },
        },
      },
    ]);

    // Act
    const storage = await remote.storage();

    // Assert
    expect(storage).toEqual({ storedBytes: 10, quotaBytes: 100, itemBytes: 50, subscriptionRequired: false });
  });

  it.each<[string, unknown, boolean]>([
    ['payments and no plan', { plan: null, renewsAt: null }, true],
    ['payments and a plan', { plan: 'Sync', renewsAt: '2027-01-15T12:00:00Z' }, false],
    ['no payments', null, false],
  ])(
    'given an account there with %s, when its storage is read for a move, then it says whether the server stores nothing until it subscribes',
    async (_, plan, required) => {
      // Arrange
      const { remote, sent } = remoteAnswering([
        200,
        {
          data: {
            createdAt: '2026-12-01T00:00:00Z',
            plan,
            storage: { storedBytes: 0, quotaBytes: null, itemBytes: null },
          },
        },
      ]);

      // Act
      const storage = await remote.storage();

      // Assert
      expect(sent.map((request) => request.url)).toEqual(['https://mosaic-api.example.net/api/accounts/me']);
      expect(storage).toEqual({ storedBytes: 0, quotaBytes: null, itemBytes: null, subscriptionRequired: required });
    },
  );
});
