import { describe, expect, it } from 'vitest';

import { inboxContentKey, inboxIdentity } from './inbox-keys';
import { unwrapContentKey, randomKey } from './vault-crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

describe("the Inbox's identity (FR-PJ-03)", () => {
  it('given one vault key, when the identity is derived twice, then both name the same items and key', async () => {
    // Arrange
    const vaultKey = await randomKey();

    // Act
    const first = await inboxIdentity(vaultKey);
    const second = await inboxIdentity(vaultKey.slice());

    // Assert
    expect(second).toEqual(first);
  });

  it('given a vault key, when the identity is derived, then every identifier is a distinct UUID', async () => {
    // Act
    const identity = await inboxIdentity(await randomKey());

    // Assert
    const ids = [identity.projectId, ...identity.columnIds, identity.viewId, identity.keyId];
    expect(identity.columnIds).toHaveLength(3);
    for (const id of ids) {
      expect(id).toMatch(UUID);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('given two vault keys, when their identities are derived, then they share no identifier', async () => {
    // Act
    const one = await inboxIdentity(await randomKey());
    const other = await inboxIdentity(await randomKey());

    // Assert
    const ofOne = new Set([one.projectId, ...one.columnIds, one.viewId, one.keyId]);
    for (const id of [other.projectId, ...other.columnIds, other.viewId, other.keyId]) {
      expect(ofOne.has(id)).toBe(false);
    }
  });

  it('given one vault key, when the content key is made twice, then it is the same key under the same id, each wrapping opening to it', async () => {
    // Arrange
    const vaultKey = await randomKey();

    // Act
    const first = await inboxContentKey(vaultKey);
    const second = await inboxContentKey(vaultKey);

    // Assert
    expect(first.keyId).toBe((await inboxIdentity(vaultKey)).keyId);
    expect(second.keyId).toBe(first.keyId);
    expect(second.key).toEqual(first.key);
    expect(first.key).toHaveLength(32);
    expect(first.wrapped).toMatchObject({ keyId: first.keyId, kind: 'Project' });
    const opened = await unwrapContentKey(vaultKey, second.keyId, 'Project', second.wrapped.wrappedKey);
    expect(opened).toEqual(first.key);
    expect(first.key).not.toEqual(vaultKey);
  });
});
