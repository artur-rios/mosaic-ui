// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { parseCss } from './testing/css';
import { appStylesheets } from './testing/tokens';

// What the look of the account's screens depends on: jsdom applies no stylesheet, so these read the rules as written.

const RULES = parseCss(appStylesheets().find(({ file }) => file === 'src/theme/account.css')?.css ?? '');

/** What the rules whose selector ends with `end` declare inside `media`, a later one over an earlier. */
function declared(end: string, media: string | null = null): Record<string, string> {
  return Object.fromEntries(
    RULES.filter((rule) => rule.media === media && rule.selector.replaceAll(/\s+/gu, ' ').endsWith(end)).flatMap(
      ({ declarations }) => declarations,
    ),
  );
}

describe('the screens of the account', () => {
  it('given a phone, when a step has a button, then the button is as wide as its fields', () => {
    // Act
    const button = declared('> button', '(width < 600px)');

    // Assert
    expect(button).toEqual({ flex: '1 0 100%' });
  });

  it('given a finger, when a link stands in a text or in a list, then it is a whole target', () => {
    // Act
    const link = declared('.screen-steps a', '(pointer: coarse)');
    const row = declared('.account-links a');

    // Assert
    expect(link).toMatchObject({ padding: 'var(--bf-space-16) var(--bf-space-8)' });
    expect(row).toMatchObject({ 'min-height': 'var(--bf-size-row)' });
  });

  it('given a card, when its window is wide, then it is centered and no wider than a form', () => {
    // Act
    const card = declared('.screen-card');

    // Assert
    expect(card).toMatchObject({ 'max-width': 'var(--bf-size-form-max)', 'margin-inline': 'auto' });
  });

  it('given a recovery key or a pairing code, when drawn, then it is taken whole and never cut', () => {
    // Act
    const code = declared('.pairing-code');

    // Assert
    expect(code).toMatchObject({ 'user-select': 'all', 'overflow-wrap': 'anywhere' });
  });
});
