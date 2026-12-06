import { describe, expect, it } from 'vitest';

import { SEA_KEYS } from './drawing-assets';
import { loadRenderer } from './load-renderer';
import { DrawingExportUnavailableError, type SeaAssets } from './sea-assets';

/** An executable holding the renderer `code`. */
function executable(code: string): SeaAssets {
  return {
    isSea: () => true,
    getAsset: ((key: string) => {
      if (key !== SEA_KEYS.renderer) {
        throw new Error(`No asset ${key}.`);
      }
      return new TextEncoder().encode(code).buffer;
    }) as SeaAssets['getAsset'],
  };
}

const scene = { elements: [], appState: {}, files: {} };
const assets = {
  font: () => Promise.resolve(null),
  trueTypeFont: () => Promise.resolve(null),
  resvg: () => Promise.resolve(new Uint8Array()),
};

describe('loadRenderer (UC-27)', () => {
  it('given the executable holding the renderer, when loaded, then its renderDrawing draws, with Node.js built-in modules at hand', async () => {
    // Arrange
    const sea = executable(
      'const { Buffer } = require("node:buffer");' +
        'exports.renderDrawing = (scene, format) => Promise.resolve(Buffer.from(format + scene.elements.length));',
    );

    // Act
    const render = loadRenderer(sea);
    const image = await render(scene, 'svg', assets);

    // Assert
    expect(new TextDecoder().decode(image)).toBe('svg0');
  });

  it('given a renderer that asks for a package, when loaded, then it is not found: the renderer runs on what it holds', () => {
    // Arrange
    const sea = executable(
      'let found = true; try { require("@napi-rs/canvas"); } catch (error) { found = error.code; }' +
        'exports.renderDrawing = () => Promise.resolve(found);',
    );

    // Act
    const render = loadRenderer(sea);

    // Assert
    return expect(render(scene, 'png', assets)).resolves.toBe('MODULE_NOT_FOUND');
  });

  it('given no executable, as in the tests, when loaded, then it says this build cannot export', () => {
    // Act
    const act = () => loadRenderer({ isSea: () => false, getAsset: executable('').getAsset });

    // Assert
    expect(act).toThrow(DrawingExportUnavailableError);
  });
});
