import { describe, expect, it } from 'vitest';

import { SEA_KEYS } from './drawing-assets';
import { DrawingExportUnavailableError, seaDrawingAssets, type SeaAssets } from './sea-assets';

/** An executable holding `assets`, by key. */
function executable(assets: Record<string, string>): SeaAssets {
  return {
    isSea: () => true,
    getAsset: ((key: string) => {
      const value = assets[key];
      if (value === undefined) {
        throw new Error(`No asset ${key}.`);
      }
      return new TextEncoder().encode(value).buffer;
    }) as SeaAssets['getAsset'],
  };
}

const decoder = new TextDecoder();

describe('seaDrawingAssets (UC-27)', () => {
  it('given an executable holding a font, its TrueType copy and resvg, when read, then each comes from its key', async () => {
    // Arrange
    const path = 'Excalifont/Excalifont-Regular-1.woff2';
    const assets = seaDrawingAssets(
      executable({
        [SEA_KEYS.font(path)]: 'woff2',
        [SEA_KEYS.trueTypeFont(path)]: 'ttf',
        [SEA_KEYS.resvg]: 'wasm',
      }),
    );

    // Act
    const [font, trueType, resvg] = await Promise.all([assets.font(path), assets.trueTypeFont(path), assets.resvg()]);

    // Assert
    expect([font, trueType, resvg].map((bytes) => decoder.decode(bytes ?? new Uint8Array()))).toEqual([
      'woff2',
      'ttf',
      'wasm',
    ]);
    expect(SEA_KEYS.trueTypeFont(path)).toBe('excalidraw/fonts/Excalifont/Excalifont-Regular-1.ttf');
  });

  it('given a font the executable does not hold (CJK), when read, then there is none', async () => {
    // Arrange
    const assets = seaDrawingAssets(executable({}));

    // Act
    const font = await assets.font('Xiaolai/Xiaolai-Regular-1.woff2');

    // Assert
    expect(font).toBeNull();
  });

  it.each([
    ['an executable without resvg', executable({})],
    ['no executable', { isSea: () => false, getAsset: executable({}).getAsset }],
  ])('given %s, when resvg is read, then it fails with code drawing-export-unavailable', async (_given, sea) => {
    // Arrange
    const assets = seaDrawingAssets(sea);

    // Act
    const act = assets.resvg();

    // Assert
    await expect(act).rejects.toBeInstanceOf(DrawingExportUnavailableError);
    await expect(act).rejects.toMatchObject({ code: 'drawing-export-unavailable' });
  });

  it('given the tests, which are not an executable, when a font is read, then it says this build cannot export', async () => {
    // Act
    const act = seaDrawingAssets().font('Excalifont/Excalifont-Regular-1.woff2');

    // Assert
    await expect(act).rejects.toBeInstanceOf(DrawingExportUnavailableError);
  });
});
