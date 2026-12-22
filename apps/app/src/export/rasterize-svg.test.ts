import { afterEach, describe, expect, it, vi } from 'vitest';

import { rasterizeSvg } from './rasterize-svg';

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLImageElement.prototype, 'decode');
});

/** jsdom's images never decode: here they do at once, as the web view's do once they loaded. */
function decodable(): void {
  Object.defineProperty(HTMLImageElement.prototype, 'decode', {
    configurable: true,
    value: () => Promise.resolve(),
  });
}

interface Painted {
  source: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** jsdom draws nothing: the image decodes at once, and the canvas records what is drawn on it and encodes `png`. */
function fakeCanvas(png: Blob | null) {
  const painted: Painted[] = [];
  const sizes: { width: number; height: number }[] = [];
  decodable();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return {
      drawImage: (image: HTMLImageElement, x: number, y: number, width: number, height: number) => {
        painted.push({ source: image.src, x, y, width, height });
      },
    } as unknown as CanvasRenderingContext2D;
  });
  const types: (string | undefined)[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    type?: string,
  ) {
    sizes.push({ width: this.width, height: this.height });
    types.push(type);
    callback(png);
  });
  return { painted, sizes, types };
}

describe('rasterizeSvg (UC-27 step 2, PNG)', () => {
  it('given an SVG, when rasterized, then it is drawn as an image on a canvas twice its size and encoded as PNG', async () => {
    // Arrange
    const canvas = fakeCanvas(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10.5" height="20"></svg>';

    // Act
    const png = await rasterizeSvg(svg, 10.5, 20);

    // Assert
    expect(png).toEqual(new Uint8Array([137, 80, 78, 71]));
    expect(canvas.sizes).toEqual([{ width: 21, height: 40 }]);
    expect(canvas.types).toEqual(['image/png']);
    expect(canvas.painted).toEqual([
      { source: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, x: 0, y: 0, width: 21, height: 40 },
    ]);
  });

  it('given a canvas that cannot encode it, when rasterized, then it fails', async () => {
    // Arrange
    fakeCanvas(null);

    // Act
    const act = rasterizeSvg('<svg xmlns="http://www.w3.org/2000/svg"/>', 1, 1);

    // Assert
    await expect(act).rejects.toThrow();
  });

  it('given no canvas to draw on, when rasterized, then it fails', async () => {
    // Arrange
    decodable();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    // Act
    const act = rasterizeSvg('<svg xmlns="http://www.w3.org/2000/svg"/>', 1, 1);

    // Assert
    await expect(act).rejects.toThrow();
  });
});
