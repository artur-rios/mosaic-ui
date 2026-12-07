import { describe, expect, it } from 'vitest';

import { randomKey } from '../vault/vault-crypto';
import { decryptItem, encryptItem, encryptedItemSize, ItemUnreadableError, itemAdditionalData } from './item-envelope';

const ITEM = '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90';
const KEY_ID = 'a1111111-0000-4000-8000-000000000000';
const TEXT = new TextEncoder();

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
