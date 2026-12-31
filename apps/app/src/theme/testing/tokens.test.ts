import { describe, expect, it } from 'vitest';

import { parseCss } from './css';
import { appStylesheets, appVariables, contrast, resolveColor, tokens } from './tokens';

describe('tokens', () => {
  it.each([
    ['light', '--bf-accent', '#0a6a68'],
    ['dark', '--bf-accent', '#40d4d0'],
    ['dark', '--bf-background', '#121212'],
    // Set for the light theme alone: the dark one keeps it.
    ['dark', '--bf-size-sidebar', '272px'],
  ] as const)("given the %s theme, when Bifrost's %s is read, then it is %s", (theme, name, value) => {
    // Act
    const all = tokens(theme);

    // Assert
    expect(all[name]).toBe(value);
  });
});

describe('appVariables', () => {
  it("given the app's own variables, when read for each theme, then the dark ones are laid over the light", () => {
    // Act
    const light = appVariables('light');
    const dark = appVariables('dark');

    // Assert
    expect(light['--calendar-color-blue']).toBe('#2b6cb0');
    expect(dark['--calendar-color-blue']).toBe('#7fb2f0');
    expect(Object.keys(dark)).toEqual(Object.keys(light));
  });

  it("given the app's own variables, when read for dark, then the two dark blocks of theme.css set the same values", () => {
    // Arrange
    const css = appStylesheets().find(({ file }) => file === 'src/theme/theme.css')?.css ?? '';
    const block = (media: string | null, selector: string) =>
      parseCss(css).filter((rule) => rule.media === media && rule.selector === selector);

    // Act
    const chosen = block(null, ":root[data-theme='dark']");
    const followed = block('(prefers-color-scheme: dark)', ":root:not([data-theme='light'])");

    // Assert
    expect(chosen).toHaveLength(1);
    expect(followed.map(({ declarations }) => declarations)).toEqual(chosen.map(({ declarations }) => declarations));
  });

  it("given the app's z-index ladder, when read, then a dialog is above the navigation and a question above a dialog", () => {
    // Act
    const app = appVariables('light');
    const layers = ['nav', 'dialog', 'question'].map((layer) => Number(app[`--app-z-${layer}`]));

    // Assert
    expect(layers).toEqual([15, 20, 25]);
  });
});

describe('resolveColor', () => {
  it.each([
    ['#0A0a0A', 'light', '#0a0a0a'],
    ['var(--bf-text)', 'dark', '#ffffff'],
    ['var(--calendar-color-green)', 'light', '#2f855a'],
    ['color-mix(in srgb, #000000 50%, #ffffff)', 'light', '#808080'],
    ['color-mix(in srgb, var(--bf-on-error) 25%, color-mix(in srgb, #000000 50%, #ffffff))', 'light', '#a0a0a0'],
  ] as const)('given %s in the %s theme, when resolved, then it is %s', (value, theme, color) => {
    // Act
    const resolved = resolveColor(value, theme);

    // Assert
    expect(resolved).toBe(color);
  });

  it('given a mix with transparent, when resolved over a surface, then it is the color seen there', () => {
    // Act
    const seen = ['#ffffff', 'var(--bf-text)'].map((under) =>
      resolveColor('color-mix(in srgb, #000000 20%, transparent)', 'light', under),
    );

    // Assert
    expect(seen).toEqual(['#cccccc', '#080808']);
  });

  it.each([
    ['white'],
    ['#fff'],
    ['transparent'],
    ['var(--not-a-variable)'],
    ['var(--bf-text, #000000)'],
    ['color-mix(in oklab, #000000 50%, #ffffff)'],
    ['color-mix(in srgb, #000000, #ffffff)'],
    // Over what, is not said.
    ['color-mix(in srgb, #000000 50%, transparent)'],
    ['color-mix(in srgb, #000000 120%, #ffffff)'],
  ])('given %s, which it cannot compute, when resolved, then it throws and names it', (value) => {
    // Act
    const resolve = () => resolveColor(value, 'light');

    // Assert
    expect(resolve).toThrow(value);
  });
});

describe('contrast', () => {
  it('given black and white, when compared either way, then the ratio is 21', () => {
    // Act
    const ratios = [contrast('#000000', '#ffffff'), contrast('#ffffff', '#000000')];

    // Assert
    expect(ratios).toEqual([21, 21]);
  });

  it('given a color against itself, when compared, then the ratio is 1', () => {
    // Act
    const ratio = contrast('#0a6a68', '#0a6a68');

    // Assert
    expect(ratio).toBe(1);
  });

  it('given a value that is not a six-digit color, when compared, then it throws', () => {
    // Act
    const compare = () => contrast('white', '#000000');

    // Assert
    expect(compare).toThrow('white');
  });
});

describe('appStylesheets', () => {
  it("given the app's stylesheets, when listed, then the theme's, the canvas's and the public pages' are there", () => {
    // Act
    const sheets = appStylesheets();

    // Assert
    expect(sheets.map(({ file }) => file)).toEqual(
      expect.arrayContaining(['src/theme/theme.css', 'src/drawings/drawing-canvas.css', 'web/pages/pages.css']),
    );
    expect(sheets.every(({ css }) => css.includes('{'))).toBe(true);
  });
});
