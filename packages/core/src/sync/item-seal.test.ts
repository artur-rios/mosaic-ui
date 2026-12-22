import { describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import { utf8 } from '../encoding';
import { decryptItem } from './item-envelope';
import { plaintextOf, sealUpload } from './item-seal';
import { verifyRevision } from './revision-signature';
import type { LocalItem } from './sync-items';

const ITEM: LocalItem = {
  itemId: '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90',
  kind: 'note',
  contentKeyId: 'a1111111-0000-4000-8000-000000000000',
  name: 'Ideas.md',
  body: utf8('# Ideas'),
  trashedAt: null,
  revision: '7',
  base: null,
  pending: true,
  changedAt: new Date('2026-12-05T10:00:00.000Z'),
  revisedAt: new Date('2026-12-05T09:00:00.000Z'),
  rejection: null,
  failure: null,
};

describe('item seal', () => {
  it('given an item, when its plaintext is taken, then it carries its kind, name, body and change time', () => {
    // Arrange
    const item = { ...ITEM, overruledDeletion: true };

    // Act
    const plaintext = plaintextOf(item);

    // Assert
    expect(plaintext).toEqual({
      kind: 'note',
      name: 'Ideas.md',
      body: ITEM.body,
      overruledDeletion: true,
      changedAt: ITEM.revisedAt?.getTime(),
    });
  });

  it('given an item, when it is sealed on a base, then the upload decrypts to it and its signature is the device’s', async () => {
    // Arrange
    const sodium = await loadSodium();
    const keys = sodium.crypto_sign_keypair();
    const key = sodium.randombytes_buf(32);

    // Act
    const upload = await sealUpload(key, { id: 'device-1', signingPrivateKey: keys.privateKey }, ITEM, '12');

    // Assert
    expect(upload).toMatchObject({
      itemId: ITEM.itemId,
      baseRevision: '12',
      contentKeyId: ITEM.contentKeyId,
      deviceId: 'device-1',
      trashedAt: null,
    });
    expect(await verifyRevision(keys.publicKey, upload, upload.signature)).toBe(true);
    const opened = await decryptItem(key, ITEM.itemId, ITEM.contentKeyId, upload.content);
    expect(opened.name).toBe('Ideas.md');
    expect(new TextDecoder().decode(opened.body)).toBe('# Ideas');
  });

  it('given an item in the Trash, when it is sealed as a first revision, then it has no base and keeps its Trash time', async () => {
    // Arrange
    const sodium = await loadSodium();
    const keys = sodium.crypto_sign_keypair();
    const trashedAt = new Date('2026-12-06T08:00:00.000Z');

    // Act
    const upload = await sealUpload(
      sodium.randombytes_buf(32),
      { id: 'device-1', signingPrivateKey: keys.privateKey },
      { ...ITEM, trashedAt },
      null,
    );

    // Assert
    expect(upload.baseRevision).toBeNull();
    expect(upload.trashedAt).toEqual(trashedAt);
    expect(await verifyRevision(keys.publicKey, upload, upload.signature)).toBe(true);
  });
});
