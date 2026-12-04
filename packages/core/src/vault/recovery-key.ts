import { loadSodium } from '../crypto/sodium';
import { RecoveryKeyInvalidError } from './errors';

// The recovery key (FR-VK-04, BR-08): 20 random bytes (160 bits), shown once as 32 characters of Crockford's base32,
// in eight groups of four joined by hyphens, such as `7K2Q-XM4D-...`. The alphabet has no I, L, O or U, so the key reads
// aloud and copies by hand without look-alikes; typed back (UC-13), case, spaces and hyphens do not matter, and O, I and
// L read as 0, 1 and 1. Argon2id derives the key that wraps the recovery envelope from the 20 bytes, not the text.

export const RECOVERY_KEY_BYTES = 20;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CHARACTERS = (RECOVERY_KEY_BYTES * 8) / 5;
const GROUP = 4;

/** A new recovery key's bytes. */
export async function generateRecoveryKey(): Promise<Uint8Array> {
  return (await loadSodium()).randombytes_buf(RECOVERY_KEY_BYTES);
}

/** The recovery key as it is shown and written down. */
export function formatRecoveryKey(bytes: Uint8Array): string {
  if (bytes.length !== RECOVERY_KEY_BYTES) {
    throw new RecoveryKeyInvalidError();
  }
  let characters = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      characters += ALPHABET.charAt((buffer >> bits) & 31);
    }
    buffer &= (1 << bits) - 1;
  }
  const groups: string[] = [];
  for (let start = 0; start < characters.length; start += GROUP) {
    groups.push(characters.slice(start, start + GROUP));
  }
  return groups.join('-');
}

/** The bytes of a typed recovery key; RecoveryKeyInvalidError when it is not one. */
export function parseRecoveryKey(text: string): Uint8Array {
  const characters = text
    .toUpperCase()
    .replace(/[\s-]+/gu, '')
    .replace(/O/gu, '0')
    .replace(/[IL]/gu, '1');
  if (characters.length !== CHARACTERS) {
    throw new RecoveryKeyInvalidError();
  }
  const bytes = new Uint8Array(RECOVERY_KEY_BYTES);
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const character of characters) {
    const value = ALPHABET.indexOf(character);
    if (value < 0) {
      throw new RecoveryKeyInvalidError();
    }
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[index] = (buffer >> bits) & 255;
      index += 1;
    }
    buffer &= (1 << bits) - 1;
  }
  return bytes;
}
