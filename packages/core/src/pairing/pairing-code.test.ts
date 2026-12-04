import { describe, expect, it } from 'vitest';

import { PairingCodeInvalidError } from './errors';
import {
  PAIRING_CODE_ALPHABET,
  formatPairingCode,
  isPairingCode,
  normalizePairingCode,
  pairingQrText,
  parsePairingQr,
} from './pairing-code';

const PAIRING_ID = 'a1111111-0000-4000-8000-000000000000';

describe('pairing codes', () => {
  it('given the alphabet, when read, then it has 31 characters and none of 0, 1, I, L or O', () => {
    // Assert
    expect(PAIRING_CODE_ALPHABET).toHaveLength(31);
    expect(new Set(PAIRING_CODE_ALPHABET).size).toBe(31);
    expect(/[01ILO]/u.test(PAIRING_CODE_ALPHABET)).toBe(false);
  });

  it.each([
    ['7KQM4WXD', '7KQM4WXD'],
    ['7kqm-4wxd', '7KQM4WXD'],
    [' 7KQM 4WXD ', '7KQM4WXD'],
  ])('given %j typed, when normalized, then it is %s', (typed, expected) => {
    // Act
    const code = normalizePairingCode(typed);

    // Assert
    expect(code).toBe(expected);
    expect(isPairingCode(typed)).toBe(true);
  });

  it.each(['', '7KQM4WX', '7KQM4WXDA', '7KQM4WX0', 'OIL1-2345', '7KQM_4WXD'])(
    'given %j typed, when normalized, then it is not a pairing code',
    (typed) => {
      // Act and Assert
      expect(() => normalizePairingCode(typed)).toThrow(PairingCodeInvalidError);
      expect(isPairingCode(typed)).toBe(false);
    },
  );

  it('given a code, when formatted, then it shows as two groups of four', () => {
    // Act and Assert
    expect(formatPairingCode('7kqm4wxd')).toBe('7KQM-4WXD');
  });

  it("given a pairing's identifier and secret, when put in a QR code and read back, then they are the same", () => {
    // Arrange
    const text = pairingQrText(PAIRING_ID, 'secret_0123456789-abcdef');

    // Act
    const read = parsePairingQr(text);

    // Assert
    expect(text).toBe(`mosaic-pair:1:${PAIRING_ID}:secret_0123456789-abcdef`);
    expect(read).toEqual({ pairingId: PAIRING_ID, secret: 'secret_0123456789-abcdef' });
  });

  it.each(['https://example.com', `mosaic-pair:2:${PAIRING_ID}:secret_0123456789`, `mosaic-pair:1:${PAIRING_ID}:x`])(
    'given %j scanned, when read, then it is not a pairing QR code',
    (text) => {
      // Act and Assert
      expect(() => parsePairingQr(text)).toThrow(PairingCodeInvalidError);
    },
  );
});
