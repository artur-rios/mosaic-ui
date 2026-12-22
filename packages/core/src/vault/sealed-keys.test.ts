import { describe, expect, it } from 'vitest';

import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { SealedKeyUnreadableError } from '../pairing/errors';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { openSealedKey, sealKey, type SealedKeyTarget } from './sealed-keys';
import { randomKey } from './vault-crypto';

const PROJECT_KEY_ID = 'a1111111-0000-4000-8000-000000000000';
const OTHER_KEY_ID = 'b2222222-0000-4000-8000-000000000000';

async function device() {
  const keys = await loadOrCreateDeviceKeys(new MemorySecureStorage());
  return { publicKey: keys.encryptionPublicKey, privateKey: keys.encryptionPrivateKey };
}

const projectKey: SealedKeyTarget = { kind: 'ContentKey', keyId: PROJECT_KEY_ID, contentKeyKind: 'Project' };

describe('sealKey and openSealedKey', () => {
  it('given the vault key sealed to a device, when that device opens it, then it is the vault key', async () => {
    // Arrange
    const receiver = await device();
    const vaultKey = await randomKey();

    // Act
    const sealed = await sealKey(vaultKey, { kind: 'VaultKey' }, receiver.publicKey);
    const opened = await openSealedKey(sealed, { kind: 'VaultKey' }, receiver);

    // Assert
    expect(opened).toEqual(vaultKey);
    expect(sealed.length).toBe(48 + 32 + 'mosaic:sealed-key:vault-key:1'.length);
  });

  it("given a project's content key sealed to a device, when that device opens it, then it is the key, and the box is within the server's bounds", async () => {
    // Arrange
    const receiver = await device();
    const contentKey = await randomKey();

    // Act
    const sealed = await sealKey(contentKey, projectKey, receiver.publicKey);
    const opened = await openSealedKey(sealed, { ...projectKey, keyId: PROJECT_KEY_ID.toUpperCase() }, receiver);

    // Assert
    expect(opened).toEqual(contentKey);
    expect(sealed.length).toBeGreaterThanOrEqual(80);
    expect(sealed.length).toBeLessThanOrEqual(512);
  });

  it('given a key sealed to another device, when this device opens it, then it is refused', async () => {
    // Arrange
    const receiver = await device();
    const other = await device();
    const sealed = await sealKey(await randomKey(), { kind: 'VaultKey' }, other.publicKey);

    // Act
    const opening = openSealedKey(sealed, { kind: 'VaultKey' }, receiver);

    // Assert
    await expect(opening).rejects.toBeInstanceOf(SealedKeyUnreadableError);
  });

  it('given a sealed key opened as another key, when opened, then it is refused rather than used as that key', async () => {
    // Arrange
    const receiver = await device();
    const sealed = await sealKey(await randomKey(), projectKey, receiver.publicKey);

    // Act
    const asVaultKey = openSealedKey(sealed, { kind: 'VaultKey' }, receiver);
    const asOtherKey = openSealedKey(sealed, { ...projectKey, keyId: OTHER_KEY_ID }, receiver);
    const asPersonal = openSealedKey(sealed, { ...projectKey, contentKeyKind: 'Personal' }, receiver);

    // Assert
    await expect(asVaultKey).rejects.toBeInstanceOf(SealedKeyUnreadableError);
    await expect(asOtherKey).rejects.toBeInstanceOf(SealedKeyUnreadableError);
    await expect(asPersonal).rejects.toBeInstanceOf(SealedKeyUnreadableError);
  });

  it('given a sealed key changed on its way, when opened, then it is refused', async () => {
    // Arrange
    const receiver = await device();
    const sealed = await sealKey(await randomKey(), { kind: 'VaultKey' }, receiver.publicKey);
    sealed[sealed.length - 1] = (sealed[sealed.length - 1] ?? 0) ^ 1;

    // Act
    const opening = openSealedKey(sealed, { kind: 'VaultKey' }, receiver);

    // Assert
    await expect(opening).rejects.toBeInstanceOf(SealedKeyUnreadableError);
  });

  it('given a key of the wrong length, when sealed, then it is refused', async () => {
    // Arrange
    const receiver = await device();

    // Act
    const sealing = sealKey(new Uint8Array(16), { kind: 'VaultKey' }, receiver.publicKey);

    // Assert
    await expect(sealing).rejects.toBeInstanceOf(TypeError);
  });
});
