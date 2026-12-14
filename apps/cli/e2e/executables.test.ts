import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The Windows executable cannot run here: this checks what the build made of it, as for the Linux one, which the
// other tests run. Node.js flips this fuse in a binary it injected an application into.
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:1';
const BUNDLE_MARKER = "Mosaic's command-line interface";
const dist = join(import.meta.dirname, '..', 'dist');

describe.each([
  ['linux-x64', 'mosaic', 'keyring.linux-x64-gnu.node', [0x7f, 0x45, 0x4c, 0x46]],
  ['win-x64', 'mosaic.exe', 'keyring.win32-x64-msvc.node', [0x4d, 0x5a]],
])('the %s build', (target, executable, addon, magic) => {
  it(`given the build, when ${executable} is inspected, then it is a single executable holding the CLI`, async () => {
    // Act
    const bytes = await readFile(join(dist, target, executable));

    // Assert
    expect([...bytes.subarray(0, magic.length)]).toEqual(magic);
    expect(bytes.includes(SEA_FUSE)).toBe(true);
    expect(bytes.includes(BUNDLE_MARKER)).toBe(true);
  });

  it(`given the build, when ${executable} is inspected, then it holds the drawing renderer, resvg and the fonts but the CJK one (UC-27)`, async () => {
    // Act
    const bytes = await readFile(join(dist, target, executable));

    // Assert
    for (const key of [
      'drawing-export.cjs',
      'resvg.wasm',
      'excalidraw/fonts/Excalifont/',
      'excalidraw/fonts/Virgil/Virgil-Regular.ttf',
    ]) {
      expect(bytes.includes(key)).toBe(true);
    }
    expect(bytes.includes('excalidraw/fonts/Xiaolai/')).toBe(false);
  });

  it(`given the build, when its folder is inspected, then the keychain's add-on is beside the executable`, async () => {
    // Act
    const bytes = await readFile(join(dist, target, addon));

    // Assert
    expect([...bytes.subarray(0, magic.length)]).toEqual(magic);
    expect((await stat(join(dist, target, addon))).size).toBeGreaterThan(100_000);
  });
});

describe('the bundles (UC-27, NFR-19)', () => {
  it.each(['mosaic.cjs', 'drawing-export.cjs'])(
    'given %s, when read, then it names no CDN: a drawing is exported with what the executable holds',
    async (bundle) => {
      // Act
      const code = await readFile(join(dist, bundle), 'utf8');

      // Assert
      expect(code).not.toMatch(/esm\.sh|unpkg\.com|jsdelivr/u);
    },
  );

  it("given the CLI's bundle, when read, then it holds none of the renderer, Pele included: the other commands start without it", async () => {
    // Act
    const code = await readFile(join(dist, 'mosaic.cjs'), 'utf8');

    // Assert
    expect(code).not.toContain('ASSETS_FALLBACK_URL');
    expect(code).not.toContain('class JSDOM');
    expect(code).not.toContain('new Resvg(');
    expect(code).not.toContain('aria-roledescription');
  });

  it('given the renderer bundle, when read, then it holds Pele, which draws the Mermaid diagrams (UC-27, UC-70)', async () => {
    // Act
    const code = await readFile(join(dist, 'drawing-export.cjs'), 'utf8');

    // Assert
    expect(code).toContain('aria-roledescription');
    expect(code).toContain('exports.renderDiagram');
  });
});
