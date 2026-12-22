import { describe, expect, it } from 'vitest';

import { RecoveryKeyInvalidError } from './errors';
import { formatRecoveryKey, generateRecoveryKey, parseRecoveryKey, RECOVERY_KEY_BYTES } from './recovery-key';

describe('the recovery key', () => {
  it('given a new recovery key, when formatted, then is eight groups of four Crockford base32 characters', async () => {
    // Arrange
    const bytes = await generateRecoveryKey();

    // Act
    const text = formatRecoveryKey(bytes);

    // Assert
    expect(bytes).toHaveLength(RECOVERY_KEY_BYTES);
    expect(text).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){7}$/u);
  });

  it('given known bytes, when formatted, then answers their known text (known answer)', () => {
    // Arrange: RFC 4648 base32 of the bytes, its alphabet mapped onto Crockford's.
    const zeros = new Uint8Array(20);
    const ones = new Uint8Array(20).fill(255);
    const counting = new Uint8Array(20).map((_, index) => index);

    // Act and assert
    expect(formatRecoveryKey(zeros)).toBe('0000-0000-0000-0000-0000-0000-0000-0000');
    expect(formatRecoveryKey(ones)).toBe('ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ');
    expect(formatRecoveryKey(counting)).toBe('000G-40R4-0M30-E209-185G-R38E-1W81-24GK');
  });

  it('given a formatted key, when parsed, then answers its bytes', async () => {
    // Arrange
    const bytes = await generateRecoveryKey();

    // Act
    const parsed = parseRecoveryKey(formatRecoveryKey(bytes));

    // Assert
    expect(parsed).toEqual(bytes);
  });

  it('given a key typed in lower case, with spaces and look-alikes, when parsed, then answers the same bytes', () => {
    // Arrange
    const typed = ' 000g 4oR4 oM3o E2o9 i85G r38e lw8I 24gk ';

    // Act
    const parsed = parseRecoveryKey(typed);

    // Assert
    expect(parsed).toEqual(parseRecoveryKey('000G-40R4-0M30-E209-185G-R38E-1W81-24GK'));
  });

  it.each([
    ['without separators', '000G40R40M30E209185GR38E1W8124GK'],
    ['with hyphens and tabs in other places', '000-G40R40-M30E2\t09185G-R38E1W8-124GK'],
    ['with I and L for 1', '000G-40R4-0M30-E209-I85G-R38E-LW8i-24GK'],
  ])('given a key typed %s, when parsed, then answers the same bytes', (_case, typed) => {
    // Act
    const parsed = parseRecoveryKey(typed);

    // Assert
    expect(parsed).toEqual(parseRecoveryKey('000G-40R4-0M30-E209-185G-R38E-1W81-24GK'));
  });

  it.each([
    ['too short', '0004-0R30-8121-GC1R-40M2-RC1G-6GW3'],
    ['too long', '000G-40R4-0M30-E209-185G-R38E-1W81-24GK-0000'],
    ['a U', 'U004-0R30-8121-GC1R-40M2-RC1G-6GW3-JF0K'],
    ['punctuation', '0004-0R30-8121-GC1R-40M2-RC1G-6GW3-JF0!'],
  ])('given text %s, when parsed, then fails as not a recovery key', (_case, text) => {
    // Act
    const act = () => parseRecoveryKey(text);

    // Assert
    expect(act).toThrow(RecoveryKeyInvalidError);
  });

  it('given bytes of another length, when formatted, then fails as not a recovery key', () => {
    // Act
    const act = () => formatRecoveryKey(new Uint8Array(16));

    // Assert
    expect(act).toThrow(RecoveryKeyInvalidError);
  });
});
