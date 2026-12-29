// @vitest-environment node
import { existsSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { bifrostBackground, bifrostFile, bifrostFonts } from './bifrost-files';

// The files of Bifrost, the design system the app's look is built on, as npm installed them.

describe('bifrostFile', () => {
  it("given Bifrost's package, when its three stylesheets are resolved, then each exists", () => {
    // Act
    const files = [bifrostFile('bifrost.css'), bifrostFile('fonts.css'), bifrostFile('accent-mosaic.css')];

    // Assert
    expect(files.map((file) => existsSync(file))).toEqual([true, true, true]);
  });
});

describe('bifrostFonts', () => {
  it('given its fonts, when listed, then there are five Geist and two JetBrains Mono files', () => {
    // Act
    const fonts = bifrostFonts();

    // Assert
    expect(fonts.map(({ name }) => name)).toEqual([
      'Geist-Bold.woff2',
      'Geist-ExtraBold.woff2',
      'Geist-Medium.woff2',
      'Geist-Regular.woff2',
      'Geist-SemiBold.woff2',
      'JetBrainsMono-Medium.woff2',
      'JetBrainsMono-Regular.woff2',
    ]);
    expect(fonts.every(({ path }) => existsSync(path))).toBe(true);
  });
});

describe('bifrostBackground', () => {
  it("given each theme, when its background is asked for, then it is the page's color in Bifrost's stylesheet", () => {
    // Act
    const backgrounds = [bifrostBackground('light'), bifrostBackground('dark')];

    // Assert
    expect(backgrounds).toEqual(['#ffffff', '#121212']);
  });

  it('given a stylesheet with no background for a theme, when it is asked for, then it throws and names the theme', () => {
    // Arrange
    const css = ':root {\n  --bf-background: #ffffff;\n}\n:root[data-theme="dark"] {\n  --bf-text: #ffffff;\n}\n';

    // Act
    const ask = () => bifrostBackground('dark', css);

    // Assert
    expect(ask).toThrow('no background for the dark theme');
    expect(bifrostBackground('light', css)).toBe('#ffffff');
  });
});
