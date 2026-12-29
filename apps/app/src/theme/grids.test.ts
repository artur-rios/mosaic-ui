// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { parseCss } from './testing/css';
import { appStylesheets } from './testing/tokens';

// What the look of a table view and of a roadmap depends on: jsdom applies no stylesheet, so these read the rules as
// written.

const GRIDS = parseCss(appStylesheets().find(({ file }) => file === 'src/theme/grids.css')?.css ?? '');

/** The selectors of a rule's list, each on one line; a comma in parentheses parts nothing. */
function selectorsOf(selector: string): string[] {
  return selector
    .replaceAll(/\s+/gu, ' ')
    .split(/, (?![^(]*\))/u)
    .map((each) => each.trim());
}

/** What the rules that name exactly `selector` in their list declare inside `media`, a later one over an earlier. */
function declared(selector: string, media: string | null = null): Record<string, string> {
  return Object.fromEntries(
    GRIDS.filter((rule) => rule.media === media && selectorsOf(rule.selector).includes(selector)).flatMap(
      ({ declarations }) => declarations,
    ),
  );
}

const FINGER = '(pointer: coarse)';
const INSIDE = 'calc(-1 * var(--bf-size-focus-ring))';
const OUTLINED = {
  color: 'var(--bf-text)',
  background: 'var(--bf-background)',
  'border-color': 'var(--bf-field-border)',
};

describe('a table view', () => {
  it('given the table, when its parts are drawn, then none is laid out as anything but a part of a table', () => {
    // Act
    const parts = GRIDS.filter(({ selector }) =>
      selectorsOf(selector).some((each) =>
        /(?:^|[ >])(?:table|thead|tbody|tr|th|td|\.view-table|\.view-table-(?:words|title))(?:[[:][^ ]*)?$/u.test(each),
      ),
    );
    const displays = parts.flatMap(({ declarations }) => declarations.filter(([property]) => property === 'display'));

    // Assert
    expect(parts.length).toBeGreaterThan(3);
    expect(displays).toEqual([]);
  });

  it('given a table wider than its room, when it scrolls, then it does so inside its wrapper', () => {
    // Act
    const wrapper = declared('.view-table-wrap');

    // Assert
    expect(wrapper).toMatchObject({ 'overflow-x': 'auto', 'container-type': 'inline-size' });
  });

  it.each([
    ['.view-table thead th:first-child', 'var(--app-card)'],
    ['.view-table [data-task] > :first-child', 'var(--bf-background)'],
  ])(
    'given a table scrolled sideways, when its first column is drawn, then it stays and covers the rest: %s',
    (cell, surface) => {
      // Act
      const first = declared(cell);

      // Assert
      expect(first).toMatchObject({
        position: 'sticky',
        left: '0',
        'z-index': 'var(--app-z-sticky-1)',
        'border-right': '1px solid var(--bf-border)',
      });
      expect({ ...declared('.view-table thead th'), ...first }.background).toBe(surface);
    },
  );

  // A collapsed border is the table's, and does not go with a cell that stays.
  it('given a first column that stays, when the lines are drawn, then each is its own cell’s', () => {
    // Act
    const table = declared('.view-table');

    // Assert
    expect(table).toMatchObject({ 'border-collapse': 'separate', 'border-spacing': '0' });
  });

  it.each(['.view-table-menu', '.view-table-wrap > p:not(.visually-hidden)'])(
    'given a table scrolled sideways, when what stands around it is drawn, then it stays in sight: %s',
    (block) => {
      // Act
      const drawn = declared(block);

      // Assert
      expect(drawn).toMatchObject({ position: 'sticky', left: '0' });
    },
  );

  it.each(['.view-table [tabindex]:focus-visible', '.view-table-editor > :focus-visible'])(
    'given a cell in focus, when its ring is drawn, then it is on its own edge: %s',
    (cell) => {
      // Act
      const focused = declared(cell);

      // Assert
      expect(focused['outline-offset']).toBe(INSIDE);
    },
  );

  it('given a row, when drawn, then it is a control high, and a whole target under a finger', () => {
    // Act
    const mouse = declared('.view-table tr');
    const finger = declared('.view-table tr', FINGER);

    // Assert
    expect(mouse.height).toBe('var(--bf-size-control)');
    expect(finger.height).toBe('var(--bf-size-min-target)');
  });

  it.each(['.view-table-header', '.view-table-open'])(
    'given a button that reads as a text, when a finger presses it, then it is a whole target: %s',
    (button) => {
      // Act
      const mouse = declared(button);
      const finger = declared(button, FINGER);

      // Assert
      expect(mouse).toMatchObject({
        'min-height': 'var(--bf-size-control-small)',
        'letter-spacing': 'inherit',
        color: 'var(--bf-muted)',
      });
      expect(finger).toMatchObject({
        'min-height': 'var(--bf-size-min-target)',
        'min-width': 'var(--bf-size-min-target)',
      });
    },
  );

  it('given a Done box, when a finger presses it, then the target around the box is a whole one', () => {
    // Act
    const finger = declared('.view-table-done::after', FINGER);

    // Assert
    expect(finger).toMatchObject({
      content: "''",
      position: 'absolute',
      inset: 'calc((var(--bf-space-20) - var(--bf-size-min-target)) / 2)',
    });
  });

  it('given a refused cell, when drawn, then it is in the error’s color', () => {
    // Act
    const refused = declared(".view-table td[aria-invalid='true']");

    // Assert
    expect(refused.color).toBe('var(--bf-error)');
  });

  it("given a column's filter open, when the project's main button is drawn, then it is outlined", () => {
    // Act
    const main = declared('.board:has(.view-table-menu form) > .button-primary');

    // Assert
    expect(main).toMatchObject(OUTLINED);
  });

  it.each(['.view-table-menu .button-quiet', '.view-columns-list > li > button'])(
    'given an action that repeats, when drawn, then it is muted, and a text under the pointer or in focus: %s',
    (button) => {
      // Act
      const drawn = declared(button);
      const hovered = declared(`${button}:hover`);
      const focused = declared(`${button}:focus-visible`);

      // Assert
      expect([drawn.color, hovered.color, focused.color]).toEqual([
        'var(--bf-muted)',
        'var(--bf-text)',
        'var(--bf-text)',
      ]);
    },
  );
});

describe('a roadmap', () => {
  it('given a row, when drawn, then it is a small control high, and a whole target under a finger', () => {
    // Act
    const mouse = declared('.roadmap');
    const finger = declared('.roadmap', FINGER);
    const row = declared('.roadmap-row');

    // Assert
    expect(mouse['--roadmap-row']).toBe('var(--bf-size-control-small)');
    expect(finger['--roadmap-row']).toBe('var(--bf-size-min-target)');
    // Its line is beside it, not in it.
    expect(row).toMatchObject({ 'min-height': 'var(--roadmap-row)', 'box-sizing': 'content-box' });
  });

  // One day is 8 pixels in the months zoom, and 3 in the quarters: a bar is as wide as its dates.
  it('given a bar, when drawn, then nothing but its dates makes it wide', () => {
    // Act
    const widths = GRIDS.filter(({ selector }) => /\.roadmap-bar(?![\w-])/u.test(selector)).flatMap(
      ({ declarations }) =>
        declarations.filter(([property]) => /^(?:min-|max-)?(?:width|inline-size)$/u.test(property)),
    );

    // Assert
    expect(widths).toEqual([]);
    expect(declared('.roadmap-bar')).toMatchObject({ background: 'var(--bf-accent)', color: 'var(--bf-on-accent)' });
  });

  it('given a roadmap scrolled, when its titles, its header and its corner are drawn, then they cover the rest', () => {
    // Act
    const [head, corner, title] = ['.roadmap-head', '.roadmap-corner', '.roadmap-title'].map((part) => declared(part));

    // Assert
    expect(head).toMatchObject({
      position: 'sticky',
      top: '0',
      'z-index': 'var(--app-z-sticky-3)',
      background: 'var(--app-card)',
    });
    expect(corner).toMatchObject({ position: 'sticky', left: '0', background: 'var(--app-card)' });
    expect(title).toMatchObject({
      position: 'sticky',
      left: '0',
      'z-index': 'var(--app-z-sticky-2)',
      background: 'var(--bf-background)',
    });
  });

  it('given what is done, when drawn, then its text is not faded with it', () => {
    // Act
    const bar = declared('.roadmap-bar.done');
    const faded = GRIDS.filter(({ selector }) => selector.includes('.done')).flatMap(({ declarations }) =>
      declarations.filter(([property]) => property === 'opacity'),
    );

    // Assert
    expect(bar).toMatchObject({ background: 'var(--calendar-done)', color: 'var(--bf-background)' });
    expect(faded).toEqual([]);
  });

  it('given a row in focus, when its rings are drawn, then the item it holds is marked too, inside the row', () => {
    // Act
    const row = declared('.roadmap-track:focus-visible');
    const bar = declared('.roadmap-track:focus-visible > .roadmap-bar:not(.roadmap-preview)');

    // Assert
    expect(row['outline-offset']).toBe(INSIDE);
    expect(bar).toMatchObject({ outline: 'var(--bf-focus-ring)', 'outline-offset': INSIDE });
  });

  it('given no change to tell, when the line that tells them is drawn, then it is no empty box', () => {
    // Act
    const empty = declared('.roadmap > .board-placed:empty');

    // Assert
    expect(empty).toMatchObject({ padding: '0', border: '0' });
    expect(empty).not.toHaveProperty('display');
  });
});
