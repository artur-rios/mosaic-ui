import { describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import { revisionSigningInput, signRevision, verifyRevision, type SignedRevision } from './revision-signature';

const REVISION: SignedRevision = {
  itemId: '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90',
  baseRevision: '7',
  contentKeyId: 'a1111111-0000-4000-8000-000000000000',
  trashedAt: new Date('2026-12-05T10:00:00.000Z'),
  content: new Uint8Array([1, 2, 3]),
};

async function signingKeys() {
  const sodium = await loadSodium();
  return sodium.crypto_sign_keypair();
}

describe('revision signature', () => {
  it('given a revision, when its signing input is made, then it names every field it covers in order', async () => {
    const sodium = await loadSodium();

    const input = new TextDecoder().decode(await revisionSigningInput(REVISION));

    expect(input).toBe(
      [
        'mosaic:revision:1',
        REVISION.itemId,
        '7',
        REVISION.contentKeyId,
        String(Date.parse('2026-12-05T10:00:00.000Z')),
        sodium.to_hex(sodium.crypto_generichash(32, REVISION.content, null)),
      ].join('\n'),
    );
  });

  it('given a first revision outside the Trash, when its signing input is made, then base and trash read as dashes', async () => {
    const input = new TextDecoder().decode(
      await revisionSigningInput({ ...REVISION, baseRevision: null, trashedAt: null }),
    );

    expect(input.split('\n')[2]).toBe('-');
    expect(input.split('\n')[4]).toBe('-');
  });

  it("given a revision signed with a device's key, when verified with its public key, then it holds", async () => {
    const keys = await signingKeys();

    const signature = await signRevision(keys.privateKey, REVISION);

    expect(signature).toHaveLength(64);
    expect(await verifyRevision(keys.publicKey, REVISION, signature)).toBe(true);
  });

  it('given a signed revision, when any field it covers changes, then it no longer verifies', async () => {
    const keys = await signingKeys();
    const signature = await signRevision(keys.privateKey, REVISION);

    for (const changed of [
      { ...REVISION, itemId: 'b2222222-0000-4000-8000-000000000000' },
      { ...REVISION, baseRevision: '8' },
      { ...REVISION, contentKeyId: 'c3333333-0000-4000-8000-000000000000' },
      { ...REVISION, trashedAt: null },
      { ...REVISION, content: new Uint8Array([1, 2, 4]) },
    ]) {
      expect(await verifyRevision(keys.publicKey, changed, signature)).toBe(false);
    }
  });

  it("given a signed revision, when verified with another device's key or a malformed signature, then it does not hold", async () => {
    const keys = await signingKeys();
    const other = await signingKeys();
    const signature = await signRevision(keys.privateKey, REVISION);

    expect(await verifyRevision(other.publicKey, REVISION, signature)).toBe(false);
    expect(await verifyRevision(keys.publicKey, REVISION, new Uint8Array(10))).toBe(false);
    expect(await verifyRevision(new Uint8Array(3), REVISION, signature)).toBe(false);
  });
});
