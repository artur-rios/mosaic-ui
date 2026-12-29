// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { declaredFor, parseCss, selectorsOf } from './testing/css';
import { appStylesheets } from './testing/tokens';

// What the look of the calendar, its event's dialog and its subscriptions depends on: jsdom applies no stylesheet, so
// these read the rules as written.

const CALENDAR = parseCss(appStylesheets().find(({ file }) => file === 'src/theme/calendar.css')?.css ?? '');

/** What the rules that name exactly `selector` in their list declare inside `media`; it throws when there is none. */
function declared(selector: string, media: string | null = null): Record<string, string> {
  return declaredFor(CALENDAR, selector, media);
}

const FINGER = '(pointer: coarse)';
const INSIDE = 'calc(-1 * var(--bf-size-focus-ring))';

describe("a calendar's entry", () => {
  it("given a kind's color, when an entry is drawn, then it tints the fill and marks the side, and the text is the theme's", () => {
    // Act
    const entry = declared('.calendar-entry');

    // Assert
    expect(entry).toMatchObject({
      background: 'color-mix(in srgb, var(--calendar-entry-color) 14%, var(--bf-background))',
      'border-left': '3px solid var(--calendar-entry-color)',
      color: 'var(--bf-text)',
    });
  });

  it("given the palette, when the rules are read, then no text is in an entry's color", () => {
    // Act
    const texts = CALENDAR.flatMap(({ declarations }) => declarations)
      .filter(([property]) => property === 'color')
      .filter(([, value]) => value.includes('--calendar-'));

    // Assert
    expect(texts).toEqual([]);
  });

  it("given a subscribed calendar's event, when drawn, then its side is in its calendar's color, dashed when out of date", () => {
    // Act
    const subscribed = declared('.calendar-entry-subscribed-event');
    const stale = declared('.calendar-entry-out-of-date');

    // Assert
    expect(subscribed['border-left']).toBe('4px double var(--calendar-entry-color)');
    expect(stale['border-left-style']).toBe('dashed');
  });

  // A letter of a project's name says nothing.
  it("given a bar of one line, when a project has no room beside the title, then it is out of the bar's sight", () => {
    // Act
    const bar = declared(':is(.calendar-month, .calendar-all-day) .calendar-entry');
    const project = declared(':is(.calendar-month, .calendar-all-day) .calendar-entry-project');

    // Assert
    expect(bar).toMatchObject({
      'flex-wrap': 'wrap',
      gap: 'var(--bf-space-40) var(--bf-space-4)',
      height: 'calc(var(--bf-type-small-height) + var(--bf-space-8))',
    });
    expect(project.flex).toBe('1 1 4rem');
  });

  it('given what is done, when drawn, then it is struck and not only grey', () => {
    // Act
    const done = declared('.calendar-entry-done');
    const title = declared('.calendar-entry-done .calendar-entry-title');

    // Assert
    expect(done.color).toBe('var(--bf-muted)');
    expect(title['text-decoration']).toBe('line-through');
  });

  it('given a finger, when a month and an agenda are drawn, then their entries are as high as it needs', () => {
    // Act
    const month = declared('.calendar-month .calendar-entry', FINGER);
    const agenda = declared('.calendar-agenda .calendar-entry', FINGER);

    // Assert
    expect(month['min-height']).toBe('var(--bf-size-control-small)');
    expect(agenda['min-height']).toBe('var(--bf-size-min-target)');
  });
});

describe('an entry at a time', () => {
  it('given its place comes from its time, when the rules are read, then none moves or sizes it', () => {
    // Act
    const rules = CALENDAR.filter((rule) =>
      selectorsOf(rule).some((each) => /\.calendar-timed(?![\w-])[^ ]*$/u.test(each)),
    );
    const placed = rules
      .flatMap(({ declarations }) => declarations)
      .filter(([property]) =>
        /^(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|top|right|bottom|left|(?:inset|margin)(?:-.+)?|translate|transform)$/u.test(
          property,
        ),
      );

    // Assert
    expect(declared('.calendar-timed').position).toBe('absolute');
    expect(placed).toEqual([]);
  });

  it('given an entry as long as its time, when drawn, then it fills it at every pointer and width', () => {
    // Act
    const entry = declared('.calendar-timed .calendar-entry');
    const heights = CALENDAR.filter(({ media }) => media !== null)
      .filter((rule) =>
        selectorsOf(rule).some((each) => /\.calendar-timed(?![\w-]).*\.calendar-entry(?![\w-])[^ ]*$/u.test(each)),
      )
      .flatMap(({ declarations }) => declarations)
      .filter(([property]) => /^(?:min-|max-)?(?:height|block-size)$/u.test(property));

    // Assert
    expect(entry).toMatchObject({ height: '100%', 'min-height': '0' });
    expect(heights).toEqual([]);
  });

  it('given an entry of one line, when drawn, then a title too long ends in an ellipsis, and what has no room beside it is out of sight', () => {
    // Act
    const entry = declared('.calendar-timed .calendar-entry', '@container (height < 44px)');
    const title = declared('.calendar-timed .calendar-entry-title', '@container (height < 44px)');

    // Assert
    // The next line is further down than the entry is high.
    expect(entry).toEqual({ 'flex-flow': 'row wrap', gap: 'var(--bf-space-40) var(--bf-space-8)' });
    expect(title).toEqual({ 'white-space': 'nowrap' });
    expect(declared('.calendar-timed .calendar-entry > *')['text-overflow']).toBe('ellipsis');
  });

  it.each([
    ['@container (44px <= height < 64px)', '2'],
    ['@container (64px <= height < 84px)', '3'],
  ])(
    'given an entry of a few lines (%s), when its title has more, then the last of its %s ends in an ellipsis',
    (room, lines) => {
      // Act
      const title = declared('.calendar-timed .calendar-entry-title', room);

      // Assert
      expect(title).toEqual({ display: '-webkit-box', '-webkit-box-orient': 'vertical', '-webkit-line-clamp': lines });
    },
  );

  it('given an entry a few letters wide, when drawn, then its title has all of it', () => {
    // Arrange
    const narrow = '@container (width < 64px)';

    // Act
    const entry = declared('.calendar-timed .calendar-entry', narrow);
    const title = declared('.calendar-timed .calendar-entry-title', narrow);
    const rest = declared('.calendar-timed :is(.calendar-entry-time, .calendar-entry-project)', narrow);

    // Assert
    expect(entry).toEqual({ 'padding-inline': 'var(--bf-space-4) 0' });
    expect(title).toEqual({ 'text-overflow': 'clip' });
    expect(rest).toEqual({ display: 'none' });
  });

  // Half an hour is then 36 px, as an entry of the month.
  it('given a finger, when the hours are drawn, then they are half as high again', () => {
    // Act
    const mouse = declared('.calendar-time-grid');
    const finger = declared('.calendar-time-grid', FINGER);

    // Assert
    expect(mouse['--calendar-hour']).toBe('3rem');
    expect(finger['--calendar-hour']).toBe('4.5rem');
  });

  // Beside another it is a few letters wide, and its place says the time already.
  it('given a narrow entry, when drawn, then its title comes before its time', () => {
    // Act
    const time = declared('.calendar-timed .calendar-entry-time');
    const title = declared('.calendar-timed .calendar-entry-title');

    // Assert
    expect(time.order).toBe('1');
    expect(title.order).toBeUndefined();
  });
});

describe('the month', () => {
  it('given seven days, when drawn at any width, then they share it equally', () => {
    // Act
    const month = declared('.calendar-month');

    // Assert
    expect(month).toMatchObject({ width: '100%', 'table-layout': 'fixed', background: 'var(--bf-background)' });
  });

  it('given a day too full, when its "+N more" is drawn, then it is no higher than an entry', () => {
    // Act
    const mouse = declared('.calendar-more');
    const finger = declared('.calendar-more', FINGER);

    // Assert
    expect(mouse).toMatchObject({ 'min-height': '0', color: 'var(--bf-muted)' });
    expect(declared('.calendar-more:hover').color).toBe('var(--bf-text)');
    expect(declared('.calendar-more:focus-visible').color).toBe('var(--bf-text)');
    expect(finger['min-height']).toBe('var(--bf-size-control-small)');
  });
});

describe('the week and the day', () => {
  it.each([
    ['.calendar-column-head', 'var(--app-card)'],
    ['.calendar-axis-head', 'var(--app-card)'],
    ['.calendar-axis-all-day', 'var(--bf-background)'],
    ['.calendar-column .calendar-all-day', 'var(--bf-background)'],
  ])('given the hours scrolled, when what stays over them is drawn, then it covers them: %s', (part, surface) => {
    // Act
    const drawn = declared(part);

    // Assert
    expect(drawn).toMatchObject({ position: 'sticky', 'z-index': 'var(--app-z-sticky-1)', background: surface });
  });

  it('given a window under 1024 px, when a day is headed, then its name is over its number, with nothing at its sides', () => {
    // Act
    const wide = declared('.calendar-column-head');
    const narrow = declared('.calendar-column-head', '(width < 1024px)');

    // Assert
    expect(wide.padding).toBe('0');
    expect(narrow['flex-direction']).toBe('column');
  });

  it('given a finger, when the all-day row is drawn, then its entries and its height grow together', () => {
    // Act
    const entry = declared('.calendar-all-day .calendar-entry', FINGER);
    const grid = declared('.calendar-time-grid', FINGER);

    // Assert
    expect(entry['min-height']).toBe('var(--bf-size-control-small)');
    expect(grid['--calendar-all-day-row']).toBe('calc(var(--bf-size-control-small) + var(--bf-space-4))');
  });
});

describe("the calendar's focus", () => {
  it.each([
    '.calendar [data-date]:focus-visible',
    '.calendar-entry:focus-visible',
    '.calendar-column:focus-visible > .calendar-column-head',
  ])('given the keyboard, when the ring is drawn, then it is inside, where nothing cuts it: %s', (part) => {
    // Act
    const focused = declared(part);

    // Assert
    expect(focused['outline-offset']).toBe(INSIDE);
  });
});

describe("the calendar's toolbar", () => {
  it("given a phone, when the period's name has no room beside the steps, then it goes under them, whole", () => {
    // Act
    const period = declared('.calendar > .calendar-toolbar h2', '(width < 600px)');

    // Assert
    expect(period).toEqual({ 'flex-basis': 'auto' });
  });

  it('given the view shown, when its button is drawn, then its fill, its edge and its weight say it', () => {
    // Act
    const each = declared('.calendar-views button');
    const shown = declared(".calendar-views button[aria-pressed='true']");

    // Assert
    expect(each['font-weight']).toBe('var(--bf-type-body-weight)');
    expect(shown).toMatchObject({
      background: 'var(--bf-container)',
      'border-color': 'var(--bf-accent)',
      'font-weight': 'var(--bf-type-button-weight)',
    });
  });

  it('given a sign alone, when a finger presses it, then it is a whole target', () => {
    // Act
    const mouse = declared('.calendar-steps button');
    const finger = declared('.calendar-steps button', FINGER);

    // Assert
    expect(mouse['min-width']).toBe('var(--bf-size-control)');
    expect(finger['min-width']).toBe('var(--bf-size-min-target)');
  });
});

describe("an event's form", () => {
  it('given room for two, when its start and its end are drawn, then they share a row', () => {
    // Act
    const form = declared('.event-form', '(width >= 600px)');
    const times = declared(".event-form > .field:has(> input[type='datetime-local'])", '(width >= 600px)');

    // Assert
    expect(form).toMatchObject({ display: 'grid', 'grid-template-columns': 'repeat(2, minmax(0, 1fr))' });
    expect(times['grid-column']).toBe('auto');
  });

  it("given a part of the form in a box, when its fields are drawn, then they add nothing to the box's room", () => {
    // Act
    const field = declared('.event-form fieldset > :is(.field, .field-hint)');

    // Assert
    expect(field.margin).toBe('0');
  });
});

describe('the subscribed calendars', () => {
  it("given a calendar's color, when its mark is drawn, then it is 16 px with an edge", () => {
    // Act
    const swatch = declared('.calendar-swatch');

    // Assert
    expect(swatch).toMatchObject({
      width: 'var(--bf-space-16)',
      height: 'var(--bf-space-16)',
      border: '1px solid var(--bf-field-border)',
    });
  });

  it("given a subscribed event's description, when drawn, then its line breaks are kept", () => {
    // Act
    const description = declared('.subscribed-event-description');

    // Assert
    expect(description['white-space']).toBe('pre-wrap');
  });
});
