import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CALENDAR_COLORS } from '@mosaic/core';
import { describe, expect, it } from 'vitest';

import { applyTheme, parseThemePreference, resolveTheme } from './theme';

describe('resolveTheme', () => {
  it.each([
    ['light', false, 'light'],
    ['light', true, 'light'],
    ['dark', false, 'dark'],
    ['system', true, 'dark'],
    ['system', false, 'light'],
  ] as const)(
    'given the preference %s and a dark system %s, when resolved, then answers %s',
    (preference, dark, theme) => {
      // Act
      const resolved = resolveTheme(preference, dark);

      // Assert
      expect(resolved).toBe(theme);
    },
  );
});

describe('parseThemePreference', () => {
  it('given a stored preference, when parsed, then answers it', () => {
    // Act
    const preference = parseThemePreference('dark');

    // Assert
    expect(preference).toBe('dark');
  });

  it('given nothing or something unknown, when parsed, then answers system', () => {
    // Act
    const missing = parseThemePreference(null);
    const unknown = parseThemePreference('sepia');

    // Assert
    expect(missing).toBe('system');
    expect(unknown).toBe('system');
  });
});

describe('applyTheme', () => {
  it('given a theme, when applied, then the document carries it and its color scheme', () => {
    // Arrange
    const root = document.createElement('html');

    // Act
    applyTheme('dark', root);

    // Assert
    expect(root.dataset.theme).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
  });
});

describe('the subscribed calendars’ palette (UC-43, FR-CA-10)', () => {
  const themeCss = readFileSync(join(import.meta.dirname, 'theme.css'), 'utf8');

  /** The value of `--name` in the CSS block `selector` opens. */
  function variable(selector: string, name: string): string {
    const start = themeCss.indexOf(`${selector} {`);
    const block = themeCss.slice(start, themeCss.indexOf('}', start));
    const value = new RegExp(`${name}:\\s*(#[0-9a-f]{6});`, 'u').exec(block)?.[1];
    if (value === undefined) {
      throw new Error(`${name} is not set in ${selector}.`);
    }
    return value;
  }

  function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5].map((at) => {
      const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrast(a: string, b: string): number {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (light + 0.05) / (dark + 0.05);
  }

  it.each([
    [':root', 'light'],
    [":root[data-theme='dark']", 'dark'],
  ])(
    'given the %s theme, when each color of the palette is read, then it is set and stands out from the surface (3:1)',
    (selector) => {
      // Arrange
      const surface = variable(selector, '--mosaic-surface');

      // Act
      const ratios = CALENDAR_COLORS.map((color) => contrast(variable(selector, `--calendar-color-${color}`), surface));

      // Assert
      for (const ratio of ratios) {
        expect(ratio).toBeGreaterThanOrEqual(3);
      }
    },
  );
});
