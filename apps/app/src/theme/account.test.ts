// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { parseCss, type CssRule } from './testing/css';
import { appStylesheets } from './testing/tokens';

// What the look of the account's screens depends on: jsdom applies no stylesheet, so these read the rules as written.

function rulesOf(path: string): CssRule[] {
  return parseCss(appStylesheets().find(({ file }) => file === path)?.css ?? '');
}

const RULES = rulesOf('src/theme/account.css');

/** The static public pages' own rules, which come after Bifrost's files alone. */
const STATIC = rulesOf('web/pages/pages.css');

/** What the rules with a selector that ends with `end` declare inside `media`, a later one over an earlier. */
function declared(end: string, media: string | null = null, rules: readonly CssRule[] = RULES): Record<string, string> {
  return Object.fromEntries(
    rules
      .filter(
        (rule) =>
          rule.media === media &&
          rule.selector
            .replaceAll(/\s+/gu, ' ')
            .split(', ')
            .some((each) => each.endsWith(end)),
      )
      .flatMap(({ declarations }) => declarations),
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

describe.each([
  ['in the app', RULES],
  ['on the static page', STATIC],
])("the plans' table %s", (_, rules) => {
  const PHONE = '(width < 600px)';

  it('given a phone, when drawn, then each plan is a card and each cell says its column, once', () => {
    // Act
    const parts = ['.plans-table', '.plans-table tbody', '.plans-table tr'].map(
      (selector) => declared(selector, PHONE, rules).display,
    );
    const card = declared('.plans-table tbody tr', PHONE, rules);
    const label = rules
      .filter(({ media, selector }) => media === PHONE && selector === '.plans-table [data-label]::before')
      .flatMap(({ declarations }) => declarations.filter(([property]) => property === 'content'));
    const heads = declared('.plans-table thead', PHONE, rules);

    // Assert
    expect(parts).toEqual(['block', 'grid', 'block']);
    expect(card).toMatchObject({ 'border-radius': 'var(--bf-radius-card)' });
    // The second, for a browser that knows it, keeps the label from being read again: the column's name is in the head.
    expect(label).toEqual([
      ['content', 'attr(data-label)'],
      ['content', "attr(data-label) / ''"],
    ]);
    // Out of sight and still read: `display: none` would take the columns' names from a screen reader.
    expect(heads).toMatchObject({ position: 'absolute', 'clip-path': 'inset(50%)' });
    expect(heads).not.toHaveProperty('display');
  });

  it('given a wider window, when drawn, then it is a table', () => {
    // Act
    const table = declared('.plans-table', null, rules);

    // Assert
    expect(table).toMatchObject({ width: '100%' });
    expect(table).not.toHaveProperty('display');
  });
});

describe('the public pages', () => {
  it("given a static page, when its stylesheet is read, then it names no variable but Bifrost's", () => {
    // Act
    const css = STATIC.flatMap(({ declarations }) => declarations.map(([, value]) => value)).join(' ');
    const foreign = [...css.matchAll(/var\((--[\w-]+)/gu)]
      .map(([, name]) => name ?? '')
      .filter((name) => !name.startsWith('--bf-'));

    // Assert: the app's own (`--app-…`) are set in theme.css, which a static page does not load.
    expect(foreign).toEqual([]);
  });

  it.each([
    ['in the app', '.public-page > nav a', RULES],
    ['on the static page', 'nav a', STATIC],
  ])('given a link of the header %s, when drawn, then it is a whole target: %s', (_, link, rules) => {
    // Act
    const drawn = declared(link, null, rules);

    // Assert
    expect(drawn).toMatchObject({
      'min-height': 'var(--bf-size-min-target)',
      // Not a least width: the words would be at uneven distances from each other.
      padding: '0 var(--bf-space-8)',
    });
    expect(drawn).not.toHaveProperty('min-width');
  });

  it.each([
    ['in the app', RULES],
    ['on the static page', STATIC],
  ])('given the note on a text to be replaced, when drawn %s, then it is a banner', (_, rules) => {
    // Act
    const note = declared('.public-page-placeholder', null, rules);

    // Assert
    expect(note).toMatchObject({
      padding: 'var(--bf-space-12)',
      border: '1px solid var(--bf-border)',
      'border-radius': 'var(--bf-radius-field)',
    });
  });

  it('given a static page, when the window grows, then its title and its inset do as in the app', () => {
    // Act
    const sizes = [null, '(width >= 600px)', '(width >= 1024px)'].map((media) => declared('h1', media, STATIC).font);
    const insets = [null, '(width >= 600px)', '(width >= 1024px)'].map(
      (media) => declared('body', media, STATIC).padding,
    );

    // Assert
    expect(sizes.map((font) => /--bf-type-[\w-]+-size[\w-]*/u.exec(font ?? '')?.[0])).toEqual([
      '--bf-type-headline-size',
      '--bf-type-display-size-medium',
      '--bf-type-display-size',
    ]);
    expect(insets.map((padding) => /--bf-size-page-inset-\w+/u.exec(padding ?? '')?.[0])).toEqual([
      '--bf-size-page-inset-compact',
      '--bf-size-page-inset-medium',
      '--bf-size-page-inset-expanded',
    ]);
  });
});
