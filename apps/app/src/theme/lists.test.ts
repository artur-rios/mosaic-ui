// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { absent, declaredFor, parseCss } from './testing/css';
import { appStylesheets } from './testing/tokens';

// What the look of Today, the lists, the settings and the focus history depends on: jsdom applies no stylesheet, so
// these read the rules as written.

const RULES = parseCss(appStylesheets().find(({ file }) => file === 'src/theme/lists.css')?.css ?? '');

/** What the rules that name exactly `selector` in their list declare inside `media`; it throws when there is none. */
function declared(selector: string, media: string | null = null): Record<string, string> {
  return declaredFor(RULES, selector, media);
}

const PHONE = '(width < 600px)';

describe('the focus history on a phone', () => {
  it('given a table of sums, when the window is under 600 px, then each row is a card and each cell says its column', () => {
    // Act
    const parts = ['.focus-history-table', '.focus-history-table tbody', '.focus-history-table tr'].map(
      (selector) => declared(selector, PHONE).display,
    );
    const card = declared('.focus-history-table tbody tr', PHONE);
    const cell = declared('.focus-history-table td', PHONE);
    const name = declared('.focus-history-table tbody th', PHONE);
    const label = RULES.filter(
      ({ media, selector }) => media === PHONE && selector === '.focus-history-table [data-label]::before',
    ).flatMap(({ declarations }) => declarations.filter(([property]) => property === 'content'));
    const heads = declared('.focus-history-table thead', PHONE);

    // Assert
    expect(parts).toEqual(['block', 'grid', 'block']);
    expect(card).toMatchObject({ background: 'var(--app-card)', 'border-radius': 'var(--bf-radius-card)' });
    expect(cell).toMatchObject({ display: 'flex' });
    expect(name).toMatchObject({ display: 'block' });
    // The second, for a browser that knows it, keeps the label from being read again: the column's name is in the head.
    expect(label).toEqual([
      ['content', 'attr(data-label)'],
      ['content', "attr(data-label) / ''"],
    ]);
    // Out of sight and still read: `display: none` would take the columns' names from a screen reader.
    expect(heads).toMatchObject({ position: 'absolute', 'clip-path': 'inset(50%)' });
    expect(heads).not.toHaveProperty('display');
  });

  it('given a table of sums, when the window is wider, then it is a table', () => {
    // Act
    const table = declared('.focus-history-table');
    const figures = declared('.focus-history-table :is(th, td):nth-last-child(-n + 2)', '(width >= 600px)');

    // Assert
    expect(table).toMatchObject({ width: '100%', 'table-layout': 'fixed' });
    expect(table).not.toHaveProperty('display');
    expect(absent(RULES, '.focus-history-table', '(width >= 600px)')).toBe(true);
    expect(figures).toMatchObject({ 'text-align': 'end' });
  });
});

describe('the rows', () => {
  it.each(['.today-task', '.today-note', '.drawings-list button', '.trash-item'])(
    'given a list, when a row is drawn, then it is as high as a row: %s',
    (row) => {
      // Act
      const drawn = declared(row);

      // Assert
      expect(drawn['min-height']).toBe('var(--bf-size-row)');
    },
  );

  it('given ▶ on a row, when a finger presses it, then it is a whole target, and with a mouse a control', () => {
    // Act
    const mouse = declared('.focus-on');
    const finger = declared('.focus-on', '(pointer: coarse)');

    // Assert
    expect(mouse).toMatchObject({ width: 'var(--bf-size-control)' });
    expect(finger).toMatchObject({ width: 'var(--bf-size-min-target)' });
    // Its height is the base's, which grows by itself.
    expect(mouse).not.toHaveProperty('min-height');
  });

  it.each(['.focus-actions button', '.focus-history .calendar-steps button'])(
    'given a finger, when a button of one word or sign is drawn, then it is as wide as a target: %s',
    (button) => {
      // Act
      const drawn = declared(button, '(pointer: coarse)');

      // Assert
      expect(drawn).toMatchObject({ 'min-width': 'var(--bf-size-min-target)' });
      expect(declared(button)).not.toHaveProperty('min-height');
    },
  );
});

describe('a row that leads to its task', () => {
  it('given ▶ after its words, when its ring is drawn, then it has room before the words and does not reach ▶', () => {
    // Act
    const words = declared('.today-task > a');

    // Assert
    expect(words).toMatchObject({
      'margin-inline': 'calc(-1 * var(--bf-space-8)) 0',
      'padding-inline': 'var(--bf-space-8) 0',
    });
  });

  it('given a milestone and its issues in one card, when drawn, then a line parts the one from the others', () => {
    // Act
    const issues = declared('.today-milestone .today-tasks');

    // Assert
    expect(issues).toMatchObject({ border: '0', 'border-top': '1px solid var(--bf-border)' });
  });
});

describe('the countdown', () => {
  it('given a session on, when its time is drawn, then it is in the display role, its figures one width', () => {
    // Act
    const left = declared('.focus-left');

    // Assert
    expect(left.font).toContain('var(--bf-type-display-size');
    expect(left['font-variant-numeric']).toBe('tabular-nums');
  });
});

describe('a choice in the settings', () => {
  it("given a choice's hint, when drawn, then it is right under its words", () => {
    // Act
    const choice = declared('.settings fieldset > .field > label');
    const hint = declared('.settings fieldset > .field > .field-hint');

    // Assert
    expect(choice).toMatchObject({ 'align-items': 'flex-end' });
    expect(hint).toMatchObject({ 'margin-left': 'calc(var(--bf-space-20) + var(--bf-space-8))' });
  });
});
