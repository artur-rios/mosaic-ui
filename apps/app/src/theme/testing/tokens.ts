// What the look's tests read: Bifrost's variables and the app's own, in each theme, the color a value comes to, and
// the contrast of two colors.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { bifrostFile } from '../../../scripts/bifrost-files';
import { parseCss } from './css';

export type ThemeName = 'light' | 'dark';

/** The app's folder, `apps/app`. */
const APP = join(import.meta.dirname, '..', '..', '..');

/** The custom properties of the stylesheet's `:root` block, with those of its dark block laid over them for dark. */
function rootVariables(css: string, theme: ThemeName): Record<string, string> {
  const rules = parseCss(css).filter(({ media }) => media === null);
  const blocks = theme === 'light' ? [':root'] : [':root', ":root[data-theme='dark']"];
  return Object.fromEntries(
    blocks
      .flatMap((block) => rules.filter(({ selector }) => selector.replaceAll('"', "'") === block))
      .flatMap(({ declarations }) => declarations.filter(([property]) => property.startsWith('--'))),
  );
}

/** Every `--bf-*` variable of the theme, by its name with the leading `--`. */
export function tokens(theme: ThemeName): Record<string, string> {
  return {
    ...rootVariables(readFileSync(bifrostFile('bifrost.css'), 'utf8'), theme),
    ...rootVariables(readFileSync(bifrostFile('accent-mosaic.css'), 'utf8'), theme),
  };
}

/** Every variable `src/theme/theme.css` sets for the theme, by its name with the leading `--`. */
export function appVariables(theme: ThemeName): Record<string, string> {
  return rootVariables(readFileSync(join(APP, 'src', 'theme', 'theme.css'), 'utf8'), theme);
}

/** The red, green and blue of `#rrggbb`, 0 to 255. */
function channels(color: string): [number, number, number] {
  if (!/^#[0-9a-f]{6}$/iu.test(color)) {
    throw new Error(`Not a color as #rrggbb: ${color}`);
  }
  return [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16)) as [number, number, number];
}

/**
 * The color `value` comes to in the theme, as `#rrggbb`: `var(--x)` is followed through Bifrost's variables and the
 * app's, and `color-mix(in srgb, A P%, B)` is computed. A mix with `transparent` has a color only over the surface it is
 * drawn on: `under`, where there is one. Throws on anything else.
 */
export function resolveColor(value: string, theme: ThemeName, under?: string): string {
  const variables = { ...tokens(theme), ...appVariables(theme) };

  function resolve(part: string, following: readonly string[]): string {
    if (/^#[0-9a-f]{6}$/iu.test(part)) {
      return part.toLowerCase();
    }
    if (part === 'transparent' && under !== undefined) {
      return resolveColor(under, theme);
    }
    const name = /^var\((--[\w-]+)\)$/u.exec(part)?.[1];
    const next = name === undefined ? undefined : variables[name];
    if (name !== undefined && next !== undefined && !following.includes(name)) {
      return resolve(next, [...following, name]);
    }
    const mix = /^color-mix\(in srgb, (.+)\)$/u.exec(part)?.[1];
    if (mix !== undefined) {
      const comma = topLevelComma(mix);
      const first = /^(.+) (\d+(?:\.\d+)?)%$/u.exec(mix.slice(0, comma));
      const share = Number(first?.[2]) / 100;
      if (comma !== -1 && first?.[1] !== undefined && share <= 1) {
        const a = channels(resolve(first[1], following));
        const b = channels(resolve(mix.slice(comma + 1).trim(), following));
        return `#${a
          .map((channel, at) => Math.round(channel * share + (b[at] ?? 0) * (1 - share)))
          .map((channel) => channel.toString(16).padStart(2, '0'))
          .join('')}`;
      }
    }
    throw new Error(`Not a color the tests can compute in the ${theme} theme: ${part} (from ${value})`);
  }

  return resolve(value.trim(), []);
}

/** The index of the first comma of `text` in no parenthesis, or -1. */
function topLevelComma(text: string): number {
  let depth = 0;
  for (let at = 0; at < text.length; at += 1) {
    const character = text.charAt(at);
    if (character === ',' && depth === 0) {
      return at;
    }
    depth += character === '(' ? 1 : character === ')' ? -1 : 0;
  }
  return -1;
}

/** How light `#rrggbb` is, 0 to 1 (WCAG's relative luminance). */
function luminance(color: string): number {
  const [red, green, blue] = channels(color).map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** WCAG's contrast ratio of two colors as `#rrggbb`, 1 to 21, whichever is the text. */
export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** The stylesheets the app writes itself, each with its path under `apps/app`. */
export function appStylesheets(): { file: string; css: string }[] {
  const theme = readdirSync(join(APP, 'src', 'theme'))
    .filter((name) => name.endsWith('.css'))
    .sort()
    .map((name) => `src/theme/${name}`);
  return [...theme, 'src/drawings/drawing-canvas.css', 'web/pages/pages.css'].map((file) => ({
    file,
    css: readFileSync(join(APP, file), 'utf8'),
  }));
}
