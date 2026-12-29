// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { contrast, resolveColor, type ThemeName } from './testing/tokens';

// Every color the app draws on another can be read (WCAG AA): 4.5:1 for a text, 3:1 for a mark, an icon, a control's
// edge or the focus ring, in the light theme and in the dark one. A new pair is added here before it is drawn.

/** A color on a surface, each a variable's name or a color `resolveColor` computes; what it must reach; and where it is. */
type Pair = [foreground: string, background: string, minimum: number, where: string];

const TEXT = 4.5;
const MARK = 3;

/** The surfaces that hold a page's content, a card, a dialog or a fill, and the ground behind the panels. */
const PANELS = ['--bf-background', '--bf-surface', '--bf-raised'];
const SURFACES = [...PANELS, '--bf-container', '--bf-ground'];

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
];

/** The pairs under their minimum in the theme, a line each. */
function tooClose(pairs: readonly Pair[], theme: ThemeName): string[] {
  const color = (value: string) => resolveColor(value.startsWith('--') ? `var(${value})` : value, theme);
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
});
