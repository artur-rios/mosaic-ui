// What `mosaic drawing export` (UC-27) draws with, taken from the packages package-lock.json pins: Excalidraw's fonts,
// as it inlines them in an SVG (WOFF2), the same fonts as TrueType for the PNG renderer (resvg reads no WOFF2), and
// resvg's WebAssembly module. The bundle's build writes them out (scripts/drawing-bundle.ts), build-sea.ts embeds them in
// the executables as assets, and src/drawings/sea-assets.ts reads them there; the unit tests read them here, from
// node_modules, as packageDrawingAssets().
//
// The TrueType fonts are made at build time from Excalidraw's own WOFF2 files, with the WOFF2 decoder Excalidraw ships
// for its glyph subsetting: nothing else is installed or committed for it. Excalidraw does not export that decoder, so
// its development chunk is copied with an export added; when a new Excalidraw moves it, this fails and says so.
//
// Excalidraw's CJK font (Xiaolai, 13 MB in 209 files) is left out: the CLI's images draw no CJK text.
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { SEA_KEYS, type DrawingAssets } from '../src/drawings/drawing-assets';

/** Excalidraw's font folders the CLI leaves out: its CJK font. */
const LEFT_OUT = new Set(['Xiaolai']);

const require = createRequire(import.meta.url);

/** Excalidraw's build folder of `build` ('prod' or 'dev'). */
function excalidrawDist(build: 'prod' | 'dev'): string {
  // Its entry is dist/prod/index.js (the package exports no other path).
  return join(dirname(dirname(require.resolve('@excalidraw/excalidraw'))), build);
}

/** resvg's WebAssembly module, from the pinned @resvg/resvg-wasm. */
export function resvgWasmPath(): string {
  return require.resolve('@resvg/resvg-wasm/index_bg.wasm');
}

/** Excalidraw's fonts the CLI ships, as paths under its `fonts/` folder with `/`, sorted. */
export async function shippedFonts(): Promise<string[]> {
  const fonts = join(excalidrawDist('prod'), 'fonts');
  const entries = await readdir(fonts, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.woff2'))
    .map((entry) => relative(fonts, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter((path) => !LEFT_OUT.has(path.split('/')[0] ?? ''))
    .sort();
}

type Woff2Decoder = (woff2: Uint8Array) => Uint8Array;

let decoder: Promise<Woff2Decoder> | null = null;

/**
 * Excalidraw's WOFF2 decoder: the chunk of its development build that holds it, copied to a temporary folder with an
 * export of its loader added, then loaded.
 */
function woff2Decoder(): Promise<Woff2Decoder> {
  decoder ??= (async () => {
    const dev = excalidrawDist('dev');
    const shared = await readFile(join(dev, 'subset-shared.chunk.js'), 'utf8');
    const chunk = /from "\.\/(chunk-[A-Z0-9]+\.js)"/u.exec(shared)?.[1];
    const code = chunk === undefined ? '' : await readFile(join(dev, chunk), 'utf8');
    if (!/^var woff2_loader_default = /mu.test(code)) {
      throw new Error(
        "Excalidraw's WOFF2 decoder was not found where apps/cli/scripts/drawing-assets.ts looks for it: check the new " +
          '@excalidraw/excalidraw and update it.',
      );
    }
    // Its imports, of chunks beside it, by their full address; and the folder Emscripten's Node.js loader asks for.
    const loadable = [
      'const __dirname = "/";',
      code
        .replace(/^\/\/# sourceMappingURL=.*$/mu, '')
        .replace(
          /from "\.\/(chunk-[A-Z0-9]+\.js)"/gu,
          (_match, file: string) => `from ${JSON.stringify(pathToFileURL(join(dev, file)).href)}`,
        ),
      'export { woff2_loader_default as mosaicWoff2Loader };',
    ].join('\n');
    const folder = await mkdtemp(join(tmpdir(), 'mosaic-woff2-'));
    try {
      const file = join(folder, 'woff2.mjs');
      await writeFile(file, loadable);
      const loaded = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as {
        mosaicWoff2Loader: () => Promise<{ decompress: Woff2Decoder }>;
      };
      const { decompress } = await loaded.mosaicWoff2Loader();
      return decompress;
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  })();
  return decoder;
}

/** A WOFF2 font as TrueType. */
export async function woff2ToTrueType(woff2: Uint8Array): Promise<Uint8Array> {
  return (await woff2Decoder())(woff2);
}

async function readIfShipped(path: string): Promise<Uint8Array | null> {
  if (path.includes('..') || !(await shippedFonts()).includes(path)) {
    return null;
  }
  return new Uint8Array(await readFile(join(excalidrawDist('prod'), 'fonts', ...path.split('/'))));
}

/** The assets from node_modules, as the executable holds them: for the unit tests. */
export function packageDrawingAssets(): DrawingAssets {
  return {
    font: readIfShipped,
    async trueTypeFont(path) {
      const woff2 = await readIfShipped(path);
      return woff2 === null ? null : woff2ToTrueType(woff2);
    },
    async resvg() {
      return new Uint8Array(await readFile(resvgWasmPath()));
    },
  };
}

/** The assets as the executable holds them, by the key it reads each with (src/drawings/sea-assets.ts). */
export async function seaAssets(): Promise<Map<string, Uint8Array>> {
  const assets = new Map<string, Uint8Array>([[SEA_KEYS.resvg, new Uint8Array(await readFile(resvgWasmPath()))]]);
  for (const path of await shippedFonts()) {
    const woff2 = new Uint8Array(await readFile(join(excalidrawDist('prod'), 'fonts', ...path.split('/'))));
    assets.set(SEA_KEYS.font(path), woff2);
    assets.set(SEA_KEYS.trueTypeFont(path), await woff2ToTrueType(woff2));
  }
  return assets;
}
