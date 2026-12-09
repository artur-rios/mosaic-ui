import { describe, expect, it } from 'vitest';

import {
  RemoteConflictError,
  RemoteEnvelopeChangedError,
  RemoteItemNotTrashedError,
  RemoteVaultExistsError,
} from '../remotes/errors';
import type { ItemUpload, Remote } from '../remotes/remote';
import { VaultNotFoundError } from '../vault/errors';

import { SAMPLE_PERSONAL_KEY_ID, sampleEnvelope, sampleEnvelopes, sampleVault } from './sample-vault';

const encoder = new TextEncoder();

function upload(overrides: Partial<ItemUpload> = {}): ItemUpload {
  return {
    itemId: '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90',
    baseRevision: null,
    contentKeyId: '5d2a9e1c-7b44-4c1a-8f3e-2a6b9c0d1e2f',
    deviceId: 'device-1',
    trashedAt: null,
    signature: new Uint8Array([1, 2, 3]),
    content: encoder.encode('ciphertext'),
    ...overrides,
  };
}

/**
 * The behavior every Remote that stores items shares, run against each implementation (the in-memory fake and
 * the folder remote), so that the fake used by the sync engine's tests behaves like the real ones. Every value it
 * stores stands for ciphertext: a remote never sees anything else.
 */
export function describeRemoteContract(name: string, create: () => Promise<Remote>): void {
  describe(`${name} (Remote contract)`, () => {
    it('given a new item, when uploaded without a base, then stores it as its current revision', async () => {
      // Arrange
      const remote = await create();
      const item = upload({ trashedAt: new Date('2027-01-14T09:00:00Z') });

      // Act
      const revision = await remote.putItem(item);

      // Assert
      expect(await remote.getItem(item.itemId)).toEqual({
        itemId: item.itemId,
        revision,
        baseRevision: null,
        contentKeyId: item.contentKeyId,
        deviceId: item.deviceId,
        trashedAt: item.trashedAt,
        signature: item.signature,
        content: item.content,
      });
    });

    it('given an item, when uploaded on its current revision, then replaces it with a new revision', async () => {
      // Arrange
      const remote = await create();
      const first = await remote.putItem(upload());

      // Act
      const second = await remote.putItem(upload({ baseRevision: first, content: encoder.encode('changed') }));

      // Assert
      expect(second).not.toBe(first);
      const stored = await remote.getItem(upload().itemId);
      expect(stored?.revision).toBe(second);
      expect(stored?.baseRevision).toBe(first);
      expect(stored?.content).toEqual(encoder.encode('changed'));
    });

    it('given an item, when uploaded on a stale revision, then refuses it naming the current one', async () => {
      // Arrange
      const remote = await create();
      const first = await remote.putItem(upload());
      const current = await remote.putItem(upload({ baseRevision: first }));

      // Act
      const act = remote.putItem(upload({ baseRevision: first, content: encoder.encode('late') }));

      // Assert
      await expect(act).rejects.toThrow(RemoteConflictError);
      await expect(act).rejects.toMatchObject({ currentRevision: current });
      expect((await remote.getItem(upload().itemId))?.revision).toBe(current);
    });

    it('given an item, when uploaded again as new, then refuses it naming the current revision', async () => {
      // Arrange
      const remote = await create();
      const current = await remote.putItem(upload());

      // Act
      const act = remote.putItem(upload());

      // Assert
      await expect(act).rejects.toMatchObject({ code: 'remote-conflict', currentRevision: current });
    });

    it('given no item, when uploaded on a base revision, then refuses it with no current revision', async () => {
      // Arrange
      const remote = await create();

      // Act
      const act = remote.putItem(upload({ baseRevision: 'gone' }));

      // Assert
      await expect(act).rejects.toMatchObject({ code: 'remote-conflict', currentRevision: null });
    });

    it('given no item, when read, then answers null', async () => {
      // Arrange
      const remote = await create();

      // Act
      const item = await remote.getItem('0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90');

      // Assert
      expect(item).toBeNull();
    });

    it('given an item in the Trash, when deleted, then answers true and it is gone (UC-52)', async () => {
      // Arrange
      const remote = await create();
      await remote.putItem(upload({ trashedAt: new Date('2027-01-14T09:00:00Z') }));

      // Act
      const deleted = await remote.deleteItem(upload().itemId);

      // Assert: a feed may name the deletion, for the devices that held the item; it lists the item no more.
      expect(deleted).toBe(true);
      expect(await remote.getItem(upload().itemId)).toBeNull();
      expect((await remote.listChanges(null)).changes.filter((change) => change.deleted !== true)).toEqual([]);
    });

    it('given an item out of the Trash, when deleted, then refuses it as not in the Trash and keeps it', async () => {
      // Arrange
      const remote = await create();
      const revision = await remote.putItem(upload());

      // Act
      const act = remote.deleteItem(upload().itemId);

      // Assert
      await expect(act).rejects.toBeInstanceOf(RemoteItemNotTrashedError);
      await expect(act).rejects.toMatchObject({ currentRevision: revision });
      expect((await remote.getItem(upload().itemId))?.revision).toBe(revision);
    });

    it('given no item, or one deleted already, when deleted, then answers false', async () => {
      // Arrange
      const remote = await create();
      await remote.putItem(upload({ trashedAt: new Date('2027-01-14T09:00:00Z') }));
      await remote.deleteItem(upload().itemId);

      // Act
      const again = await remote.deleteItem(upload().itemId);
      const never = await remote.deleteItem('a1111111-0000-4000-8000-000000000000');

      // Assert
      expect(again).toBe(false);
      expect(never).toBe(false);
    });

    it('given items, when the changes are listed from the start, then answers each current revision', async () => {
      // Arrange
      const remote = await create();
      const a = await remote.putItem(upload({ itemId: 'a1111111-0000-4000-8000-000000000000' }));
      const b = await remote.putItem(upload({ itemId: 'b2222222-0000-4000-8000-000000000000' }));
      const b2 = await remote.putItem(upload({ itemId: 'b2222222-0000-4000-8000-000000000000', baseRevision: b }));

      // Act
      const feed = await remote.listChanges(null);

      // Assert
      expect(feed.changes).toHaveLength(2);
      expect(feed.changes).toEqual(
        expect.arrayContaining([
          { itemId: 'a1111111-0000-4000-8000-000000000000', revision: a },
          { itemId: 'b2222222-0000-4000-8000-000000000000', revision: b2 },
        ]),
      );
      expect(typeof feed.cursor).toBe('string');
    });

    it('given a cursor, when nothing changed since, then answers no changes and the same cursor', async () => {
      // Arrange
      const remote = await create();
      await remote.putItem(upload());
      const { cursor } = await remote.listChanges(null);

      // Act
      const feed = await remote.listChanges(cursor);

      // Assert
      expect(feed).toEqual({ changes: [], cursor });
    });

    it('given a cursor, when an item changed since, then answers at least that change', async () => {
      // Arrange
      const remote = await create();
      const first = await remote.putItem(upload());
      const { cursor } = await remote.listChanges(null);
      const second = await remote.putItem(upload({ baseRevision: first }));

      // Act
      const feed = await remote.listChanges(cursor);

      // Assert
      expect(feed.changes).toContainEqual({ itemId: upload().itemId, revision: second });
      expect(feed.cursor).not.toBe(cursor);
    });

    it('given no envelopes, when read, then answers null', async () => {
      // Arrange
      const remote = await create();

      // Act
      const envelopes = await remote.getEnvelopes();

      // Assert
      expect(envelopes).toBeNull();
    });

    it('given envelopes, when replaced, then answers the latest', async () => {
      // Arrange
      const remote = await create();
      await remote.putEnvelopes(sampleEnvelopes(1));

      // Act
      await remote.putEnvelopes(sampleEnvelopes(2));

      // Assert
      expect(await remote.getEnvelopes()).toEqual(sampleEnvelopes(2));
    });

    it('given no vault, when one is created, then holds its envelopes and its content keys', async () => {
      // Arrange
      const remote = await create();
      const vault = sampleVault();
      vault.contentKeys.push({
        keyId: 'd4444444-0000-4000-8000-000000000000',
        kind: 'Project',
        wrappedKey: new Uint8Array([9]),
      });

      // Act
      await remote.createVault(vault);

      // Assert
      expect(await remote.getEnvelopes()).toEqual(vault.envelopes);
      expect(await remote.listContentKeys()).toEqual(vault.contentKeys);
      expect((await remote.listContentKeys()).map((key) => key.kind)).toEqual(['Personal', 'Project']);
    });

    it('given a vault, when another is created, then fails as existing and keeps the first one unchanged', async () => {
      // Arrange
      const remote = await create();
      await remote.createVault(sampleVault(1));
      const second = sampleVault(2);
      second.contentKeys.push({
        keyId: 'd4444444-0000-4000-8000-000000000000',
        kind: 'Project',
        wrappedKey: new Uint8Array([9]),
      });

      // Act
      const act = remote.createVault(second);

      // Assert
      await expect(act).rejects.toThrow(RemoteVaultExistsError);
      expect(await remote.getEnvelopes()).toEqual(sampleEnvelopes(1));
      expect(await remote.listContentKeys()).toEqual([
        { keyId: SAMPLE_PERSONAL_KEY_ID, kind: 'Personal', wrappedKey: new Uint8Array([1, 7]) },
      ]);
    });

    it('given a vault, when its passphrase envelope is replaced naming the one it holds, then only that envelope changes (UC-12)', async () => {
      // Arrange
      const remote = await create();
      const vault = sampleVault(1);
      await remote.createVault(vault);

      // Act
      await remote.replacePassphraseEnvelope(sampleEnvelope(40), vault.envelopes.passphrase);

      // Assert
      expect(await remote.getEnvelopes()).toEqual({
        passphrase: sampleEnvelope(40),
        recovery: vault.envelopes.recovery,
      });
      expect(await remote.listContentKeys()).toEqual(vault.contentKeys);
    });

    it('given a passphrase envelope replaced since it was read, when replaced naming the one read, then fails as changed and keeps the newer one', async () => {
      // Arrange
      const remote = await create();
      const vault = sampleVault(1);
      await remote.createVault(vault);
      await remote.replacePassphraseEnvelope(sampleEnvelope(40), vault.envelopes.passphrase);

      // Act
      const act = remote.replacePassphraseEnvelope(sampleEnvelope(50), vault.envelopes.passphrase);

      // Assert
      await expect(act).rejects.toThrow(RemoteEnvelopeChangedError);
      expect(await remote.getEnvelopes()).toEqual({
        passphrase: sampleEnvelope(40),
        recovery: vault.envelopes.recovery,
      });
    });

    it('given a vault, when its passphrase envelope is replaced naming the recovery envelope, then fails as changed and keeps it', async () => {
      // Arrange
      const remote = await create();
      const vault = sampleVault(1);
      await remote.createVault(vault);

      // Act
      const act = remote.replacePassphraseEnvelope(sampleEnvelope(40), vault.envelopes.recovery);

      // Assert
      await expect(act).rejects.toThrow(RemoteEnvelopeChangedError);
      expect(await remote.getEnvelopes()).toEqual(vault.envelopes);
    });

    it('given no vault, when a passphrase envelope is replaced, then fails as there is no vault and makes none', async () => {
      // Arrange
      const remote = await create();

      // Act
      const act = remote.replacePassphraseEnvelope(sampleEnvelope(40), sampleEnvelope(1));

      // Assert
      await expect(act).rejects.toThrow(VaultNotFoundError);
      expect(await remote.getEnvelopes()).toBeNull();
    });

    it('given content keys, when listed, then answers each latest key sorted by identifier, with its kind', async () => {
      // Arrange
      const remote = await create();
      const b = 'b2222222-0000-4000-8000-000000000000';
      const a = 'a1111111-0000-4000-8000-000000000000';
      await remote.putContentKey({ keyId: b, kind: 'Project', wrappedKey: new Uint8Array([1]) });
      await remote.putContentKey({ keyId: a, kind: 'Personal', wrappedKey: new Uint8Array([2]) });
      await remote.putContentKey({ keyId: b, kind: 'Project', wrappedKey: new Uint8Array([3]) });

      // Act
      const keys = await remote.listContentKeys();

      // Assert
      expect(keys).toEqual([
        { keyId: a, kind: 'Personal', wrappedKey: new Uint8Array([2]) },
        { keyId: b, kind: 'Project', wrappedKey: new Uint8Array([3]) },
      ]);
    });

    it('given a content key, when deleted, then answers true and it is no longer listed', async () => {
      // Arrange
      const remote = await create();
      await remote.putContentKey({
        keyId: 'a1111111-0000-4000-8000-000000000000',
        kind: 'Project',
        wrappedKey: new Uint8Array([1]),
      });

      // Act
      const deleted = await remote.deleteContentKey('a1111111-0000-4000-8000-000000000000');
      const deletedAgain = await remote.deleteContentKey('a1111111-0000-4000-8000-000000000000');

      // Assert
      expect(deleted).toBe(true);
      expect(deletedAgain).toBe(false);
      expect(await remote.listContentKeys()).toEqual([]);
    });
  });
}
