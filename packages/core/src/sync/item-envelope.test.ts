import { describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import { NONCE_BYTES, randomKey } from '../vault/vault-crypto';
import { decryptItem, encryptItem, encryptedItemSize, ItemUnreadableError, itemAdditionalData } from './item-envelope';

const ITEM = '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90';
const KEY_ID = 'a1111111-0000-4000-8000-000000000000';
const TEXT = new TextEncoder();

/** An item's content with the header `header` as written, as a device of another version could write it. */
async function contentWithHeader(key: Uint8Array, header: unknown, body: Uint8Array): Promise<Uint8Array> {
  const sodium = await loadSodium();
  const head = TEXT.encode(JSON.stringify(header));
  const plaintext = new Uint8Array(4 + head.length + body.length);
  new DataView(plaintext.buffer).setUint32(0, head.length, false);
  plaintext.set(head, 4);
  plaintext.set(body, 4 + head.length);
  const nonce = sodium.randombytes_buf(NONCE_BYTES);
  const sealed = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    plaintext,
    itemAdditionalData(ITEM, KEY_ID),
    null,
    nonce,
    key,
  );
  return Uint8Array.from([1, ...nonce, ...sealed]);
}

describe('item envelope', () => {
  it('given an item, when its encrypted size is asked before encrypting, then it is the size of its content once encrypted', async () => {
    // Arrange
    const key = await randomKey();
    const item = { kind: 'attachment', name: 'attachments/café.png', body: new Uint8Array(1000) };

    // Act
    const size = encryptedItemSize(item);

    // Assert
    expect(size).toBe((await encryptItem(key, ITEM, KEY_ID, item)).length);
  });

  it('given an item, when encrypted and decrypted with its key, then its kind, name and body come back', async () => {
    const key = await randomKey();
    const body = TEXT.encode('# Groceries\n\n- milk\n');

    const content = await encryptItem(key, ITEM, KEY_ID, { kind: 'note', name: 'Groceries.md', body });
    const item = await decryptItem(key, ITEM, KEY_ID, content);

    expect(item).toEqual({ kind: 'note', name: 'Groceries.md', body });
  });

  it('given a change that overruled a deletion (FR-SY-27), when encrypted and decrypted, then it still says so, and its size is known before', async () => {
    // Arrange
    const key = await randomKey();
    const item = { kind: 'note', name: 'Groceries.md', body: TEXT.encode('- milk\n'), overruledDeletion: true };

    // Act
    const content = await encryptItem(key, ITEM, KEY_ID, item);

    // Assert
    expect(await decryptItem(key, ITEM, KEY_ID, content)).toStrictEqual(item);
    expect(encryptedItemSize(item)).toBe(content.length);
  });

  it('given an item that overruled no deletion, when encrypted and decrypted, then nothing says it did, and its header is the kind and the name only', async () => {
    // Arrange
    const key = await randomKey();
    const item = { kind: 'note', name: 'Groceries.md', body: TEXT.encode('- milk\n'), overruledDeletion: false };

    // Act
    const content = await encryptItem(key, ITEM, KEY_ID, item);

    // Assert
    expect(await decryptItem(key, ITEM, KEY_ID, content)).toStrictEqual({
      kind: 'note',
      name: 'Groceries.md',
      body: item.body,
    });
    expect(content.length).toBe(encryptedItemSize({ kind: 'note', name: 'Groceries.md', body: item.body }));
  });

  it('given a change time (UC-38), when encrypted and decrypted, then it comes back with the item, and its size is known before', async () => {
    // Arrange
    const key = await randomKey();
    const item = { kind: 'note', name: 'Groceries.md', body: TEXT.encode('- milk\n'), changedAt: 1_765_000_000_123 };

    // Act
    const content = await encryptItem(key, ITEM, KEY_ID, item);

    // Assert
    expect(content[0]).toBe(1);
    expect(await decryptItem(key, ITEM, KEY_ID, content)).toStrictEqual(item);
    expect(encryptedItemSize(item)).toBe(content.length);
  });

  it('given a change time and an overruled deletion, when encrypted and decrypted, then both come back', async () => {
    // Arrange
    const key = await randomKey();
    const item = {
      kind: 'note',
      name: 'Groceries.md',
      body: TEXT.encode('- milk\n'),
      overruledDeletion: true,
      changedAt: 42,
    };

    // Act
    const content = await encryptItem(key, ITEM, KEY_ID, item);

    // Assert
    expect(await decryptItem(key, ITEM, KEY_ID, content)).toStrictEqual(item);
  });

  it('given a header written before change times were (format 1), when decrypted, then the item has none', async () => {
    // Arrange
    const key = await randomKey();
    const body = TEXT.encode('- milk\n');
    const content = await contentWithHeader(key, { kind: 'note', name: 'Groceries.md' }, body);

    // Act
    const item = await decryptItem(key, ITEM, KEY_ID, content);

    // Assert
    expect(item).toStrictEqual({ kind: 'note', name: 'Groceries.md', body });
  });

  it.each([['soon'], [-1], [1.5], [null], [Number.MAX_SAFE_INTEGER + 2]])(
    'given a header whose change time is %s, when decrypted, then the item reads without one',
    async (changedAt) => {
      // Arrange
      const key = await randomKey();
      const body = TEXT.encode('- milk\n');
      const content = await contentWithHeader(key, { kind: 'note', name: 'Groceries.md', changedAt }, body);

      // Act
      const item = await decryptItem(key, ITEM, KEY_ID, content);

      // Assert
      expect(item).toStrictEqual({ kind: 'note', name: 'Groceries.md', body });
    },
  );

  it('given a header with fields this version does not know, when decrypted, then they are ignored', async () => {
    // Arrange
    const key = await randomKey();
    const body = TEXT.encode('- milk\n');
    const content = await contentWithHeader(key, { kind: 'note', name: 'a.md', changedAt: 7, later: 'x' }, body);

    // Act
    const item = await decryptItem(key, ITEM, KEY_ID, content);

    // Assert
    expect(item).toStrictEqual({ kind: 'note', name: 'a.md', body, changedAt: 7 });
  });

  it('given an encrypted item, when read, then neither its name nor its body appears in it', async () => {
    const key = await randomKey();

    const content = await encryptItem(key, ITEM, KEY_ID, {
      kind: 'note',
      name: 'Secret plans.md',
      body: TEXT.encode('the secret plans'),
    });

    const text = new TextDecoder('latin1').decode(content);
    expect(text).not.toContain('Secret plans');
    expect(text).not.toContain('secret plans');
    expect(content[0]).toBe(1);
  });

  it('given an encrypted item, when decrypted as another item or with another key identifier, then it is unreadable', async () => {
    const key = await randomKey();
    const content = await encryptItem(key, ITEM, KEY_ID, { kind: 'note', name: 'a', body: new Uint8Array([1]) });

    await expect(decryptItem(key, 'b2222222-0000-4000-8000-000000000000', KEY_ID, content)).rejects.toBeInstanceOf(
      ItemUnreadableError,
    );
    await expect(decryptItem(key, ITEM, 'b2222222-0000-4000-8000-000000000000', content)).rejects.toBeInstanceOf(
      ItemUnreadableError,
    );
  });

  it('given an encrypted item, when its bytes are changed or the key is another, then it is unreadable', async () => {
    const key = await randomKey();
    const content = await encryptItem(key, ITEM, KEY_ID, { kind: 'note', name: 'a', body: new Uint8Array([1]) });
    const tampered = content.slice();
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;

    await expect(decryptItem(key, ITEM, KEY_ID, tampered)).rejects.toBeInstanceOf(ItemUnreadableError);
    await expect(decryptItem(await randomKey(), ITEM, KEY_ID, content)).rejects.toBeInstanceOf(ItemUnreadableError);
    await expect(decryptItem(key, ITEM, KEY_ID, new Uint8Array([2, 0, 0]))).rejects.toBeInstanceOf(ItemUnreadableError);
  });

  it('given identifiers in any case, when the additional data is made, then it is the same lowercase text', () => {
    expect(new TextDecoder().decode(itemAdditionalData(ITEM.toUpperCase(), KEY_ID.toUpperCase()))).toBe(
      `mosaic:item:${ITEM}:${KEY_ID}:1`,
    );
  });
});
