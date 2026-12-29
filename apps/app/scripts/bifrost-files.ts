// Bifrost's files, as npm installed them: the design system's variables, fonts and Mosaic's accent (the package
// `bifrost-tokens`). The app's stylesheet imports them by name; the tests and the build's scripts ask here for where
// they are, so that nothing else has to know the package.
import { readdirSync } from 'node:fs';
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
