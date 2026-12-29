// @vitest-environment node
import { CALENDAR_COLORS } from '@mosaic/core';
import { describe, expect, it } from 'vitest';

import { contrast, resolveColor, type ThemeName } from './testing/tokens';

// Every color the app draws on another can be read (WCAG AA): 4.5:1 for a text, 3:1 for a mark, an icon, a control's
// edge or the focus ring, in the light theme and in the dark one. A new pair is added here before it is drawn.

/**
 * A color on a surface, each a variable's name or a color `resolveColor` computes; what it must reach; and where it is. A
 * surface that lets another through is written with it: `--app-hover-surface over --app-card`.
 */
type Pair = [foreground: string, background: string, minimum: number, where: string];

const TEXT = 4.5;
const MARK = 3;

/** The surfaces that hold a page's content, a card, a dialog or a fill, and the ground behind the panels. */
const PANELS = ['--bf-background', '--bf-surface', '--bf-raised'];
const SURFACES = [...PANELS, '--bf-container', '--bf-ground'];

/** The app's own surfaces, each another of Bifrost's by theme. */
const APP_SURFACES = ['--app-card', '--app-floating'];

/** The tone of what is hovered on any surface, over each that holds a quiet or an outlined destructive button. */
const HOVERED_SURFACES = ['--bf-background', ...APP_SURFACES].map((surface) => `--app-hover-surface over ${surface}`);

/** What a calendar's entry is marked with: the subscribed calendars' palette (UC-43, FR-CA-10) and the work items. */
const CALENDAR_MARKS = [...CALENDAR_COLORS.map((color) => `--calendar-color-${color}`), '--calendar-work-item'];

/** The fill of an entry in each color, which also marks Mosaic's events and what is done; and under the pointer. */
const [ENTRY_FILLS, HOVERED_FILLS] = [14, 20].map((share) =>
  [...CALENDAR_MARKS, '--calendar-event', '--calendar-done'].map(
    (color) => `color-mix(in srgb, var(${color}) ${String(share)}%, var(--bf-background))`,
  ),
) as [string[], string[]];

function on(surfaces: readonly string[], foreground: string, minimum: number, where: string): Pair[] {
  return surfaces.map((surface) => [foreground, surface, minimum, where]);
}

// Two pairs the app must not draw, as they fail in the light theme: `--bf-field-border` on `--bf-container` (2.90:1) and
// `--bf-success` as a text on `--bf-container` (4.49:1).
const PAIRS: Pair[] = [
  ...on(SURFACES, '--bf-text', TEXT, 'a text'),
  ...on(SURFACES, '--bf-muted', TEXT, 'a quiet text'),
  ...on(SURFACES, '--bf-accent', TEXT, 'a link or a selected item'),
  ['--bf-on-accent', '--bf-accent', TEXT, "the primary button's text"],
  ...on(PANELS, '--bf-error', TEXT, 'an error'),
  ...on(PANELS, '--bf-success', TEXT, 'a success'),
  ...on(PANELS, '--bf-warning', TEXT, 'a warning'),
  ...on(PANELS, '--bf-info', TEXT, 'an information'),
  ['--bf-on-error', '--bf-error', TEXT, "the destructive button's text"],
  ...on(PANELS, '--bf-field-border', MARK, "a field's or an outlined control's edge"),
  ...on(SURFACES, '--bf-accent', MARK, 'the focus ring'),
  ...on(APP_SURFACES, '--bf-text', TEXT, 'a text on a card or in a dialog'),
  ...on(APP_SURFACES, '--bf-muted', TEXT, 'a quiet text on a card or in a dialog'),
  ...on(APP_SURFACES, '--bf-accent', TEXT, 'a link on a card or in a dialog'),
  ...on(APP_SURFACES, '--bf-error', TEXT, 'an error on a card or in a dialog'),
  ...on(APP_SURFACES, '--bf-field-border', MARK, "a field's edge on a card or in a dialog"),
  ['--bf-field-border', '--bf-ground', MARK, "the theme control's edge on the rail and the sidebar"],
  ...on(['--bf-background', ...APP_SURFACES], '--bf-warning', MARK, "a warning banner's edge"),
  ...on(['--bf-background', ...APP_SURFACES], '--bf-accent', MARK, 'the edge of the plan in use'),
  ['--bf-on-accent', '--app-accent-hover', TEXT, "the hovered primary button's text"],
  ['--bf-on-error', '--app-error-hover', TEXT, "the hovered destructive button's text"],
  ['--bf-text', '--bf-hover', TEXT, "a hovered button's text"],
  ['--bf-accent', '--bf-hover', TEXT, 'a hovered link of Today'],
  ...on(HOVERED_SURFACES, '--bf-text', TEXT, "a hovered quiet button's text, or a row's of the account"),
  ...on(HOVERED_SURFACES, '--bf-muted', TEXT, "a hovered quiet button's text where it repeats"),
  ...on(HOVERED_SURFACES, '--bf-accent', TEXT, "a hovered quiet button's text"),
  ...on(HOVERED_SURFACES, '--bf-error', TEXT, "a hovered outlined destructive button's text and edge"),
  ['--bf-text', '--bf-accent-tint', TEXT, "a selected text, the subscriptions' notice"],
  [
    '--bf-text',
    'color-mix(in srgb, var(--bf-accent) 30%, var(--bf-background))',
    TEXT,
    "the canvas's tool in use, and its key",
  ],
  ['--bf-accent', '--bf-accent-tint', MARK, "an icon of the canvas's menus that is on"],
  ['--bf-muted', '--bf-hover', TEXT, 'a hovered line that links to the open note'],
  ...on(
    ['--bf-background', '--bf-container'],
    '--bf-warning',
    MARK,
    "a conflict mark's edge on a row and on the open one",
  ),
  ...CALENDAR_MARKS.flatMap((color) => on(PANELS, color, MARK, "a calendar entry's mark")),
  ['--bf-on-accent', '--bf-accent', TEXT, "a roadmap bar's text"],
  ['--bf-background', '--calendar-done', TEXT, "a done roadmap bar's text"],
  ...on(['--bf-background', '--app-card'], '--calendar-color-red', MARK, "the roadmap's today line"),
  ...on(['--bf-background', '--app-card'], '--calendar-done', MARK, 'a done bar, point or milestone on the roadmap'),
  ['--bf-error', '--bf-background', TEXT, "a table's refused cell"],
  ...on(ENTRY_FILLS, '--bf-text', TEXT, "a calendar entry's text"),
  ...on(ENTRY_FILLS, '--bf-muted', TEXT, "a calendar entry's time, and all of a done one"),
  ...on(HOVERED_FILLS, '--bf-text', TEXT, "a hovered calendar entry's text"),
  ...on(HOVERED_FILLS, '--bf-muted', TEXT, "a hovered calendar entry's time"),
  ...on([...ENTRY_FILLS, ...HOVERED_FILLS], '--bf-accent', MARK, "a calendar entry's focus ring"),
  ...CALENDAR_COLORS.flatMap((color) =>
    on(APP_SURFACES, `--calendar-color-${color}`, MARK, "a subscribed calendar's mark in a dialog"),
  ),
];

/** The pairs under their minimum in the theme, a line each. */
function tooClose(pairs: readonly Pair[], theme: ThemeName): string[] {
  const named = (value: string) => (value.startsWith('--') ? `var(${value})` : value);
  const color = (value: string) => {
    const [top = '', under] = value.split(' over ').map(named);
    return resolveColor(top, theme, under);
  };
  return pairs.flatMap(([foreground, background, minimum, where]) => {
    const ratio = contrast(color(foreground), color(background));
    // Cut, not rounded: 4.499 must not read as the 4.50 it misses.
    const shown = (Math.floor(ratio * 100) / 100).toFixed(2);
    return ratio >= minimum
      ? []
      : [`${where}: ${foreground} on ${background} in the ${theme} theme is ${shown}:1, under ${minimum}:1`];
  });
}

describe('the contrast of the look', () => {
  it.each(['light', 'dark'] as const)(
    'given the pairs the app draws, when read in the %s theme, then each reaches its minimum',
    (theme) => {
      // Act
      const failures = tooClose(PAIRS, theme);

      // Assert
      expect(failures).toEqual([]);
    },
  );

  it('given a pair below its minimum, when checked, then the failure names it', () => {
    // Arrange
    const pairs: Pair[] = [
      ['--bf-text', '--bf-container', TEXT, 'a text'],
      ['--bf-field-border', '--bf-container', MARK, "a field's edge"],
      ['#777777', '#ffffff', TEXT, 'a grey'],
    ];

    // Act
    const failures = tooClose(pairs, 'light');

    // Assert
    expect(failures).toEqual([
      "a field's edge: --bf-field-border on --bf-container in the light theme is 2.90:1, under 3:1",
      'a grey: #777777 on #ffffff in the light theme is 4.47:1, under 4.5:1',
    ]);
  });

  // Bifrost's own, one step from the page, is the card's tone or nearly.
  it.each(['light', 'dark'] as const)(
    'given the tone of what is hovered, when drawn on each surface in the %s theme, then it can be told from it',
    (theme) => {
      // Act
      const ratios = HOVERED_SURFACES.map((hovered) => {
        const surface = `var(${hovered.split(' over ')[1] ?? ''})`;
        return contrast(resolveColor('var(--app-hover-surface)', theme, surface), resolveColor(surface, theme));
      });

      // Assert
      expect(ratios.filter((ratio) => ratio < 1.1)).toEqual([]);
    },
  );
});
