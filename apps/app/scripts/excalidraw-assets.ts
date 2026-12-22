// Excalidraw's assets served by the app itself (UC-26, NFR-19: the app loads nothing from outside). Excalidraw draws in
// fonts it loads by address at run time, from `window.EXCALIDRAW_ASSET_PATH` and, when that fails, from a CDN (esm.sh)
// written into its code. This Vite plugin copies the fonts of the pinned @excalidraw/excalidraw into the build, under
// `excalidraw-assets/fonts/`, serves them from the package while developing, rewrites the CDN fallback to that same
// folder of the app, and fails the build if any chunk still names a CDN: a newer Excalidraw that loads from elsewhere
// stops the build rather than reach outside. The app points Excalidraw at the folder (src/drawings/excalidraw-assets.ts).
// Excalidraw's languages but English go in a folder of their own, which the PWA leaves out of its cache.
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';

import type { Plugin } from 'vite';

/** The app's folder of Excalidraw's assets: what `window.EXCALIDRAW_ASSET_PATH` names, from the app's origin. */
export const EXCALIDRAW_ASSETS_FOLDER = 'excalidraw-assets';

/**
 * Where the chunks of Excalidraw's languages go, but English's: the app shows Excalidraw in English (`langCode`), so
 * they are never loaded, and the PWA does not cache them (vite.config.ts).
 */
export const EXCALIDRAW_LOCALES_FOLDER = 'assets/excalidraw-locales';

/** Vite's own name for a chunk. */
const CHUNK_NAME = 'assets/[name]-[hash].js';

/** A language's module of Excalidraw, but English's and the list of languages' completeness. */
const UNUSED_LOCALE = /\/@excalidraw\/excalidraw\/dist\/[a-z]+\/locales\/(?!en-|percentages-)[^/]+\.js$/u;

/** The file name of a chunk whose first module is `facadeModuleId`. */
function chunkFileName({ facadeModuleId }: { facadeModuleId: string | null }): string {
  return facadeModuleId !== null && UNUSED_LOCALE.test(facadeModuleId.split(sep).join('/'))
    ? `${EXCALIDRAW_LOCALES_FOLDER}/[name]-[hash].js`
    : CHUNK_NAME;
}

/** Addresses of CDNs that no built chunk may name. */
const CDN = /https:\/\/(?:esm\.sh|unpkg\.com|cdn\.jsdelivr\.net)\//u;

/** Excalidraw's fallback base for its fonts: a CDN address of the package's `dist/prod/` (0.18, in its dev and prod builds). */
const FALLBACK = /"ASSETS_FALLBACK_URL",\s*`https:\/\/esm\.sh\/\$\{.*?\}\/dist\/prod\/`/u;

/** The fallback rewritten: the app's own folder, from wherever the app is served. */
const OWN_FALLBACK = `"ASSETS_FALLBACK_URL",globalThis.location.origin+"/${EXCALIDRAW_ASSETS_FOLDER}/"`;

/**
 * The folder of the Excalidraw build the app loads, where its `fonts/` are: its entry's (`dist/prod/index.js` when built,
 * `dist/dev/index.js` under the `development` condition). Both builds hold the same fonts.
 */
export function excalidrawDistFolder(): string {
  return dirname(createRequire(import.meta.url).resolve('@excalidraw/excalidraw'));
}

/** Every file under `folder`, as paths relative to it with `/`. */
async function filesUnder(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

/** `code` with Excalidraw's CDN fallback rewritten to the app's folder; null when it holds none. */
export function withOwnFallback(code: string): string | null {
  return FALLBACK.test(code) ? code.replace(FALLBACK, OWN_FALLBACK) : null;
}

export interface ExcalidrawAssetsOptions {
  /** Excalidraw's `dist/prod` folder; the installed package's by default. */
  dist?: string;
}

/** The plugin: see above. */
export function excalidrawAssets({ dist = excalidrawDistFolder() }: ExcalidrawAssetsOptions = {}): Plugin {
  const fonts = join(dist, 'fonts');
  let rewritten = false;
  return {
    name: 'mosaic:excalidraw-assets',
    config() {
      return { build: { rolldownOptions: { output: { chunkFileNames: chunkFileName } } } };
    },
    transform(code, id) {
      if (!id.includes('@excalidraw/excalidraw/dist/')) {
        return null;
      }
      const own = withOwnFallback(code);
      if (own === null) {
        return null;
      }
      rewritten = true;
      return { code: own, map: null };
    },
    async generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk' && CDN.test(output.code)) {
          this.error(
            `${output.fileName} names a CDN: Excalidraw would load from outside the app (NFR-19). ` +
              'Check what the new @excalidraw/excalidraw loads, and rewrite it in apps/app/scripts/excalidraw-assets.ts.',
          );
        }
      }
      const shipsExcalidraw = Object.values(bundle).some(
        (output) => output.type === 'chunk' && Object.keys(output.modules).some((id) => id.includes('@excalidraw/')),
      );
      if (shipsExcalidraw && !rewritten) {
        this.error("Excalidraw's font fallback was not found to rewrite: check apps/app/scripts/excalidraw-assets.ts.");
      }
      for (const file of await filesUnder(fonts)) {
        this.emitFile({
          type: 'asset',
          fileName: `${EXCALIDRAW_ASSETS_FOLDER}/fonts/${file}`,
          source: await readFile(join(fonts, ...file.split('/'))),
        });
      }
    },
    configureServer(server) {
      // While developing, the fonts come from the package as they are.
      server.middlewares.use(`/${EXCALIDRAW_ASSETS_FOLDER}/fonts/`, (request, response, next) => {
        const wanted = decodeURIComponent((request.url ?? '').split('?')[0] ?? '').replace(/^\/+/u, '');
        void filesUnder(fonts).then(async (files) => {
          if (!files.includes(wanted)) {
            next();
            return;
          }
          response.setHeader('Content-Type', 'font/woff2');
          response.end(await readFile(join(fonts, ...wanted.split('/'))));
        }, next);
      });
    },
  };
}
