// Bifrost's files, as npm installed them: the design system's variables, fonts and Mosaic's accent (the package
// `bifrost-tokens`). The app's stylesheet imports them by name; the tests and the build's scripts ask here for where
// they are, so that nothing else has to know the package.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const { resolve } = createRequire(import.meta.url);

/** The absolute path of one of the stylesheets the app takes from Bifrost. */
export function bifrostFile(name: 'bifrost.css' | 'fonts.css' | 'accent-mosaic.css'): string {
  return resolve(`bifrost-tokens/${name}`);
}

/** The fonts `fonts.css` loads, from the folder it names beside itself, sorted by name. */
export function bifrostFonts(): { name: string; path: string }[] {
  const folder = join(dirname(bifrostFile('fonts.css')), 'fonts');
  return readdirSync(folder)
    .filter((name) => name.endsWith('.woff2'))
    .sort()
    .map((name) => ({ name, path: join(folder, name) }));
}

/** The page's background in the theme, as `#rrggbb`, for where a page's head must name a color and cannot say `var()`. */
export function bifrostBackground(
  theme: 'light' | 'dark',
  css: string = readFileSync(bifrostFile('bifrost.css'), 'utf8'),
): string {
  const block = theme === 'light' ? ':root' : ':root\\[data-theme="dark"\\]';
  const found = new RegExp(`^${block}\\s*\\{[^}]*?--bf-background:\\s*(#[0-9a-f]{6});`, 'imu').exec(css)?.[1];
  if (found === undefined) {
    throw new Error(`Bifrost's stylesheet has no background for the ${theme} theme.`);
  }
  return found;
}
