import { PairingCodeInvalidError } from './errors';

// A pairing's code (UC-11 step 2, FR-VK-09): 8 characters drawn by the server from 31 that have no look-alike among them
// (no 0/O, 1/I/L), about 39.6 bits. It is shown in two groups of four, `7KQM-4WXD`; typed back, case, spaces and hyphens
// do not matter. The CLI and the app both send it as typed, normalized, and the server keeps only its hash.

export const PAIRING_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const PAIRING_CODE_LENGTH = 8;

const CODE_PATTERN = new RegExp(`^[${PAIRING_CODE_ALPHABET}]{${String(PAIRING_CODE_LENGTH)}}$`, 'u');

/** The code `typed` holds, in capitals without separators; PairingCodeInvalidError when it is not a pairing code. */
export function normalizePairingCode(typed: string): string {
  const code = typed.replace(/[\s-]/gu, '').toUpperCase();
  if (!CODE_PATTERN.test(code)) {
    throw new PairingCodeInvalidError();
  }
  return code;
}

/** Whether `typed` holds a pairing code. */
export function isPairingCode(typed: string): boolean {
  try {
    normalizePairingCode(typed);
    return true;
  } catch {
    return false;
  }
}

/** The code as it is shown: two groups of four joined by a hyphen. */
export function formatPairingCode(code: string): string {
  const normalized = normalizePairingCode(code);
  return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
}

/** What a pairing's QR code holds: its identifier and its one-time secret, after a prefix that says what it is. */
export const PAIRING_QR_PREFIX = 'mosaic-pair:1:';

/** The text of a pairing's QR code. */
export function pairingQrText(pairingId: string, secret: string): string {
  return `${PAIRING_QR_PREFIX}${pairingId}:${secret}`;
}

/** The pairing identifier and secret a scanned QR code holds; PairingCodeInvalidError when it is not a pairing's. */
export function parsePairingQr(text: string): { pairingId: string; secret: string } {
  const match = /^mosaic-pair:1:([0-9a-f-]{36}):([A-Za-z0-9_-]{16,128})$/u.exec(text.trim());
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new PairingCodeInvalidError();
  }
  return { pairingId: match[1], secret: match[2] };
}
