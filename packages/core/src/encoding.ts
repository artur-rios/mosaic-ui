// Small encodings shared by the core, on what every platform has (atob, btoa, Web Crypto), so the same code runs in
// Node.js, browsers and web views.

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** The bytes of a base64 text; throws on text that is not base64. */
export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Whether `a` and `b` hold the same bytes. Not in constant time: for comparing what is not secret, such as ciphertext. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** The SHA-256 of a text's UTF-8 bytes, in lowercase hexadecimal. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toHex(new Uint8Array(digest));
}

const encoder = new TextEncoder();

/**
 * `text` in UTF-8, as this realm's Uint8Array: libsodium refuses another realm's, which a web view's or a test DOM's
 * TextEncoder may answer.
 */
export function utf8(text: string): Uint8Array {
  return Uint8Array.from(encoder.encode(text));
}
