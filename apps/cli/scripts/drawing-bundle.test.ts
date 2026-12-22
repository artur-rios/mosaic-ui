import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ASSET_BASE } from '../src/drawings/drawing-assets';
import { seaAssets } from './drawing-assets';
import { drawingBundle, withOwnFallback, withoutSyncXhrWorker } from './drawing-bundle';

// The plugin that keeps `mosaic drawing export` inside the executable (UC-27, NFR-19).

const FALLBACK_CODE =
  'P(jn,"ASSETS_FALLBACK_URL",`https://esm.sh/${M.PKG_NAME?`${M.PKG_NAME}@${M.PKG_VERSION}`:"@excalidraw/excalidraw"}/dist/prod/`);var Xo=jn;';

const XHR_CODE = 'const syncWorkerFile = require.resolve("./xhr-sync-worker.js");';
const XHR_ID = '/x/node_modules/jsdom/lib/jsdom/living/xhr/XMLHttpRequest-impl.js';
const EXCALIDRAW_ID = '/x/node_modules/@excalidraw/excalidraw/dist/prod/chunk.js';

/**
 * How long listing the real assets may take: it decodes every font Excalidraw ships from WOFF2 to TrueType through a
 * WebAssembly decoder, as the build does. Under a second alone, it passed 5 s on CI running every check at once.
 */
const ASSET_LISTING_MS = 30_000;

type Hook = (...args: unknown[]) => unknown;

function hook(plugin: ReturnType<typeof drawingBundle>, name: 'transform' | 'generateBundle'): Hook {
  return plugin[name] as Hook;
}

function chunk(fileName: string, code: string, modules: string[] = []) {
  return { type: 'chunk', fileName, code, modules: Object.fromEntries(modules.map((id) => [id, {}])) };
}

/** Assets of a few bytes, as the plugin is given them. */
const ASSETS = () =>
  Promise.resolve(
    new Map([
      ['resvg.wasm', new Uint8Array([1])],
      ['excalidraw/fonts/Virgil/Virgil-Regular.ttf', new Uint8Array([2])],
    ]),
  );

/** Runs generateBundle over `bundle`, answering what it emitted and the error it raised. */
async function generate(plugin: ReturnType<typeof drawingBundle>, bundle: Record<string, unknown>) {
  const emitted: { fileName: string; source: string | Uint8Array }[] = [];
  const context = {
    emitFile: (file: { fileName: string; source: string | Uint8Array }) => {
      emitted.push(file);
      return file.fileName;
    },
    error: (message: string) => {
      throw new Error(message);
    },
  };
  let error: Error | null = null;
  try {
    await hook(plugin, 'generateBundle').call(context, {}, bundle);
  } catch (caught) {
    error = caught as Error;
  }
  return { emitted, error };
}

describe('withOwnFallback and withoutSyncXhrWorker', () => {
  it("given Excalidraw's CDN fallback, when rewritten, then it is the CLI's own asset address", () => {
    expect(withOwnFallback(FALLBACK_CODE)).toBe(`P(jn,"ASSETS_FALLBACK_URL",${JSON.stringify(ASSET_BASE)});var Xo=jn;`);
    expect(withOwnFallback('var a = 1;')).toBeNull();
  });

  it("given jsdom's synchronous XMLHttpRequest worker, when rewritten, then no file is looked for beside the bundle", () => {
    expect(withoutSyncXhrWorker(XHR_CODE)).toBe('const syncWorkerFile = "mosaic:no-synchronous-requests";');
    expect(withoutSyncXhrWorker('var a = 1;')).toBeNull();
  });

  it("given the pinned Excalidraw's build the CLI bundles, when every chunk of it is rewritten, then none names a CDN", async () => {
    // Arrange
    const dist = dirname(createRequire(import.meta.url).resolve('@excalidraw/excalidraw'));
    const chunks = (await readdir(dist)).filter((name) => name.endsWith('.js'));

    // Act
    const codes = await Promise.all(
      chunks.map(async (name) => {
        const code = await readFile(join(dist, name), 'utf8');
        return withOwnFallback(code) ?? code;
      }),
    );

    // Assert
    expect(codes.some((code) => code.includes(`"ASSETS_FALLBACK_URL",${JSON.stringify(ASSET_BASE)}`))).toBe(true);
    expect(codes.filter((code) => /esm\.sh|unpkg\.com|jsdelivr/u.test(code))).toEqual([]);
  });

  it('given the pinned jsdom, when its XMLHttpRequest is rewritten, then it looks for no worker file', async () => {
    // Arrange
    const jsdom = dirname(createRequire(import.meta.url).resolve('jsdom/package.json'));
    const code = await readFile(join(jsdom, 'lib', 'jsdom', 'living', 'xhr', 'XMLHttpRequest-impl.js'), 'utf8');

    // Act
    const rewritten = withoutSyncXhrWorker(code);

    // Assert
    expect(rewritten).not.toBeNull();
    expect(rewritten).not.toContain('require.resolve(');
  });
});

describe('drawingBundle', () => {
  it.each([
    [EXCALIDRAW_ID, FALLBACK_CODE, withOwnFallback(FALLBACK_CODE)],
    [XHR_ID, XHR_CODE, withoutSyncXhrWorker(XHR_CODE)],
    ['/x/src/main.ts', FALLBACK_CODE, null],
  ])('given %s, when transformed, then it is rewritten as it needs', (id, code, expected) => {
    // Act
    const result = hook(drawingBundle({ assets: ASSETS }), 'transform')(code, id);

    // Assert
    expect(result).toEqual(expected === null ? null : { code: expected, map: null });
  });

  it('given a chunk naming a CDN, when the bundle is written, then it fails saying so (NFR-19)', async () => {
    // Act
    const { error } = await generate(drawingBundle({ assets: ASSETS }), {
      'mosaic.cjs': chunk('mosaic.cjs', 'fetch("https://unpkg.com/x")'),
    });

    // Assert
    expect(error?.message).toContain('mosaic.cjs names a CDN');
  });

  it.each([
    ["Excalidraw's fallback", EXCALIDRAW_ID, 'fallback was not found'],
    ["jsdom's worker", XHR_ID, 'XMLHttpRequest worker was not found'],
  ])(
    'given %s in the bundle and never rewritten, when the bundle is written, then it fails',
    async (_given, id, message) => {
      // Act
      const { error } = await generate(drawingBundle({ assets: ASSETS }), {
        'mosaic.cjs': chunk('mosaic.cjs', 'var a;', [id]),
      });

      // Assert
      expect(error?.message).toContain(message);
    },
  );

  it('given both rewritten, when the renderer is written, then it passes and writes each asset with the list of them and it by key', async () => {
    // Arrange
    const plugin = drawingBundle({ assets: ASSETS });
    hook(plugin, 'transform')(FALLBACK_CODE, EXCALIDRAW_ID);
    hook(plugin, 'transform')(XHR_CODE, XHR_ID);

    // Act
    const { emitted, error } = await generate(plugin, {
      'drawing-export.cjs': chunk('drawing-export.cjs', 'var a;', [EXCALIDRAW_ID, XHR_ID]),
    });

    // Assert
    expect(error).toBeNull();
    expect(emitted).toEqual([
      { type: 'asset', fileName: 'drawing-assets/resvg.wasm', source: new Uint8Array([1]) },
      {
        type: 'asset',
        fileName: 'drawing-assets/excalidraw/fonts/Virgil/Virgil-Regular.ttf',
        source: new Uint8Array([2]),
      },
      {
        type: 'asset',
        fileName: 'drawing-assets.json',
        source: JSON.stringify({
          'drawing-export.cjs': 'drawing-export.cjs',
          'resvg.wasm': 'drawing-assets/resvg.wasm',
          'excalidraw/fonts/Virgil/Virgil-Regular.ttf': 'drawing-assets/excalidraw/fonts/Virgil/Virgil-Regular.ttf',
        }),
      },
    ]);
  });

  it(
    'given the pinned packages, when the assets are listed, then they hold resvg and each font but the CJK one, as WOFF2 and TrueType',
    async () => {
      // Act
      const assets = await seaAssets();

      // Assert
      const keys = [...assets.keys()];
      expect(keys).toContain('resvg.wasm');
      expect(keys.filter((key) => key.includes('Xiaolai'))).toEqual([]);
      const excalifont = keys.filter((key) => key.startsWith('excalidraw/fonts/Excalifont/'));
      expect(excalifont.filter((key) => key.endsWith('.woff2'))).toHaveLength(excalifont.length / 2);
      const trueType = assets.get(excalifont.find((key) => key.endsWith('.ttf')) ?? '') ?? new Uint8Array();
      expect([...trueType.subarray(0, 4)]).toEqual([0, 1, 0, 0]);
    },
    ASSET_LISTING_MS,
  );
});
