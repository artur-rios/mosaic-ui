import type { NewVault, VaultEnvelope, VaultEnvelopes } from '../remotes/remote';

/** An envelope of stand-in bytes: a remote stores it as it is, and never reads it. */
export function sampleEnvelope(seed: number): VaultEnvelope {
  return {
    wrappedKey: new Uint8Array([seed, seed + 1, seed + 2]),
    salt: new Uint8Array(16).fill(seed),
    opsLimit: 3,
    memLimit: 268_435_456,
  };
}

/** Both envelopes, of stand-in bytes. */
export function sampleEnvelopes(seed = 1): VaultEnvelopes {
  return { passphrase: sampleEnvelope(seed), recovery: sampleEnvelope(seed + 10) };
}

export const SAMPLE_PERSONAL_KEY_ID = 'c3333333-0000-4000-8000-000000000000';

/** A new vault of stand-in bytes: both envelopes and the personal content key. */
export function sampleVault(seed = 1): NewVault {
  return {
    envelopes: sampleEnvelopes(seed),
    contentKeys: [{ keyId: SAMPLE_PERSONAL_KEY_ID, kind: 'Personal', wrappedKey: new Uint8Array([seed, 7]) }],
  };
}
