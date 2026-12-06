// @vitest-environment node
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { excalidrawAssets, excalidrawDistFolder, withOwnFallback } from './excalidraw-assets';

// The plugin that keeps Excalidraw's fonts in the app (UC-26, NFR-19).

const folders: string[] = [];

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
});

/** A `dist/prod` folder with two fonts in it. */
async function distWithFonts(): Promise<string> {
  const dist = await mkdtemp(join(tmpdir(), 'excalidraw-dist-'));
  folders.push(dist);
  await mkdir(join(dist, 'fonts', 'Excalifont'), { recursive: true });
  await mkdir(join(dist, 'fonts', 'Virgil'), { recursive: true });
  await writeFile(join(dist, 'fonts', 'Excalifont', 'Excalifont-Regular-1.woff2'), 'excalifont');
  await writeFile(join(dist, 'fonts', 'Virgil', 'Virgil-Regular.woff2'), 'virgil');
  return dist;
}

const FALLBACK_CODE =
  'P(jn,"ASSETS_FALLBACK_URL",`https://esm.sh/${M.PKG_NAME?`${M.PKG_NAME}@${M.PKG_VERSION}`:"@excalidraw/excalidraw"}/dist/prod/`);var Xo=jn;';

type Hook = (...args: unknown[]) => unknown;

function hook(plugin: ReturnType<typeof excalidrawAssets>, name: 'transform' | 'generateBundle'): Hook {
  return plugin[name] as Hook;
}

/** Runs generateBundle over `bundle`, answering what it emitted and the error it raised. */
async function generate(plugin: ReturnType<typeof excalidrawAssets>, bundle: Record<string, unknown>) {
  const emitted: { fileName: string; source: Buffer }[] = [];
  const context = {
    emitFile: (file: { fileName: string; source: Buffer }) => {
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

function chunk(fileName: string, code: string, modules: string[] = []) {
  return { type: 'chunk', fileName, code, modules: Object.fromEntries(modules.map((id) => [id, {}])) };
}

describe('withOwnFallback', () => {
  it("given Excalidraw's fallback to esm.sh, when rewritten, then it is the app's own folder", () => {
    // Act
    const code = withOwnFallback(FALLBACK_CODE);

    // Assert
    expect(code).toBe('P(jn,"ASSETS_FALLBACK_URL",globalThis.location.origin+"/excalidraw-assets/");var Xo=jn;');
  });

  it('given code without the fallback, when rewritten, then there is nothing to rewrite', () => {
    // Act
    const code = withOwnFallback('var a = 1;');

    // Assert
    expect(code).toBeNull();
  });

  it.each(['prod', 'dev'])(
    "given the pinned Excalidraw's %s build, when every chunk of it is rewritten, then none names a CDN any more",
    async (build) => {
      // Arrange
      const dist = join(excalidrawDistFolder(), '..', build);
      const chunks = (await readdir(dist)).filter((name) => name.endsWith('.js'));

      // Act
      const codes = await Promise.all(
        chunks.map(async (name) => {
          const code = await readFile(join(dist, name), 'utf8');
          return withOwnFallback(code) ?? code;
        }),
      );

      // Assert
      expect(codes.some((code) => code.includes('globalThis.location.origin+"/excalidraw-assets/"'))).toBe(true);
      expect(codes.filter((code) => /esm\.sh|unpkg\.com|jsdelivr/u.test(code))).toEqual([]);
    },
  );
});

describe('excalidrawAssets chunk names', () => {
  type ChunkFileNames = (chunk: { facadeModuleId: string | null }) => string;

  function chunkFileNames(): ChunkFileNames {
    const plugin = excalidrawAssets({ dist: '/nowhere' });
    const config = (
      plugin.config as () => { build: { rolldownOptions: { output: { chunkFileNames: ChunkFileNames } } } }
    )();
    return config.build.rolldownOptions.output.chunkFileNames;
  }

  it.each([
    [
      '/x/node_modules/@excalidraw/excalidraw/dist/prod/locales/ko-KR-MTYHY66A.js',
      'assets/excalidraw-locales/[name]-[hash].js',
    ],
    ['/x/node_modules/@excalidraw/excalidraw/dist/prod/locales/en-B4ZKOASM.js', 'assets/[name]-[hash].js'],
    ['/x/node_modules/@excalidraw/excalidraw/dist/prod/locales/percentages-BXMCSKIN.js', 'assets/[name]-[hash].js'],
    ['/x/src/drawings/DrawingCanvas.tsx', 'assets/[name]-[hash].js'],
  ])('given the chunk of %s, when named, then it is %s: languages the app never shows are kept apart', (id, name) => {
    expect(chunkFileNames()({ facadeModuleId: id })).toBe(name);
  });

  it('given a chunk of no module, when named, then it is named as Vite names it', () => {
    expect(chunkFileNames()({ facadeModuleId: null })).toBe('assets/[name]-[hash].js');
  });
});

describe('excalidrawAssets', () => {
  it("given a chunk of Excalidraw, when transformed, then its fallback is the app's folder", () => {
    // Arrange
    const plugin = excalidrawAssets({ dist: '/nowhere' });

    // Act
    const result = hook(plugin, 'transform')(
      FALLBACK_CODE,
      '/x/node_modules/@excalidraw/excalidraw/dist/prod/chunk.js',
    );

    // Assert
    expect(result).toEqual({ code: withOwnFallback(FALLBACK_CODE), map: null });
  });

  it("given a module that is not Excalidraw's, when transformed, then it is left as it is", () => {
    // Arrange
    const plugin = excalidrawAssets({ dist: '/nowhere' });

    // Act
    const result = hook(plugin, 'transform')(FALLBACK_CODE, '/x/src/main.ts');

    // Assert
    expect(result).toBeNull();
  });

  it('given a build, when it is written, then every font of Excalidraw is in excalidraw-assets/fonts, byte for byte', async () => {
    // Arrange
    const plugin = excalidrawAssets({ dist: await distWithFonts() });

    // Act
    const { emitted, error } = await generate(plugin, { 'index.js': chunk('index.js', 'var a;') });

    // Assert
    expect(error).toBeNull();
    expect(emitted.map((file) => [file.fileName, file.source.toString()])).toEqual([
      ['excalidraw-assets/fonts/Excalifont/Excalifont-Regular-1.woff2', 'excalifont'],
      ['excalidraw-assets/fonts/Virgil/Virgil-Regular.woff2', 'virgil'],
    ]);
  });

  it('given a chunk naming a CDN, when the build is written, then it fails saying so (NFR-19)', async () => {
    // Arrange
    const plugin = excalidrawAssets({ dist: await distWithFonts() });

    // Act
    const { error } = await generate(plugin, { 'a.js': chunk('assets/a.js', 'fetch("https://unpkg.com/x")') });

    // Assert
    expect(error?.message).toContain('assets/a.js names a CDN');
  });

  it('given Excalidraw in the build and its fallback never found, when the build is written, then it fails: a newer Excalidraw is checked first', async () => {
    // Arrange
    const plugin = excalidrawAssets({ dist: await distWithFonts() });

    // Act
    const { error } = await generate(plugin, {
      'a.js': chunk('assets/a.js', 'var a;', ['/x/node_modules/@excalidraw/excalidraw/dist/prod/index.js']),
    });

    // Assert
    expect(error?.message).toContain('fallback was not found');
  });

  it('given Excalidraw in the build and its fallback rewritten, when the build is written, then it passes', async () => {
    // Arrange
    const plugin = excalidrawAssets({ dist: await distWithFonts() });
    hook(plugin, 'transform')(FALLBACK_CODE, '/x/node_modules/@excalidraw/excalidraw/dist/prod/chunk.js');

    // Act
    const { error } = await generate(plugin, {
      'a.js': chunk('assets/a.js', 'var a;', ['/x/node_modules/@excalidraw/excalidraw/dist/prod/index.js']),
    });

    // Assert
    expect(error).toBeNull();
  });

  it('given the dev server, when a font is asked for, then it is served from the package; anything else is passed on', async () => {
    // Arrange
    const plugin = excalidrawAssets({ dist: await distWithFonts() });
    let middleware: ((request: unknown, response: unknown, next: () => void) => void) | undefined;
    const server = {
      middlewares: {
        use: (_path: string, handler: typeof middleware) => {
          middleware = handler;
        },
      },
    };
    (plugin.configureServer as (server: unknown) => void)(server);
    const serve = (url: string) =>
      new Promise<{ body: string | null; type: string | null }>((resolve) => {
        const headers: Record<string, string> = {};
        middleware?.(
          { url },
          {
            setHeader: (name: string, value: string) => (headers[name] = value),
            end: (body: Buffer) => {
              resolve({ body: body.toString(), type: headers['Content-Type'] ?? null });
            },
          },
          () => {
            resolve({ body: null, type: null });
          },
        );
      });

    // Act
    const font = await serve('/Virgil/Virgil-Regular.woff2?v=1');
    const missing = await serve('/Virgil/Other.woff2');
    const outside = await serve('/../../package.json');

    // Assert
    expect(font).toEqual({ body: 'virgil', type: 'font/woff2' });
    expect(missing.body).toBeNull();
    expect(outside.body).toBeNull();
  });
});
