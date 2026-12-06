import * as nodeSea from 'node:sea';

import { MosaicError } from '@mosaic/core';

import { SEA_KEYS, type DrawingAssets } from './drawing-assets';

// The drawing assets the executable holds (UC-27): build-sea.ts embeds them as the single executable's assets, under
// SEA_KEYS (scripts/drawing-assets.ts makes them), and they are read from there. Nothing is read from disk or the
// network.

/** The executable's assets, as `node:sea` reads them. */
export type SeaAssets = Pick<typeof nodeSea, 'isSea' | 'getAsset'>;

/** This build cannot draw images: it is not the executable, which holds what they are drawn with. */
export class DrawingExportUnavailableError extends MosaicError {
  constructor() {
    super(
      'drawing-export-unavailable',
      'This build of the CLI cannot export drawings: the mosaic executable holds what they are drawn with.',
    );
  }
}

/** The assets of the running executable. */
export function seaDrawingAssets(sea: SeaAssets = nodeSea): DrawingAssets {
  const read = (key: string): Uint8Array | null => {
    if (!sea.isSea()) {
      throw new DrawingExportUnavailableError();
    }
    try {
      return new Uint8Array(sea.getAsset(key));
    } catch {
      return null;
    }
  };
  return {
    font: (path) => Promise.resolve().then(() => read(SEA_KEYS.font(path))),
    trueTypeFont: (path) => Promise.resolve().then(() => read(SEA_KEYS.trueTypeFont(path))),
    resvg: () =>
      Promise.resolve().then(() => {
        const wasm = read(SEA_KEYS.resvg);
        if (wasm === null) {
          throw new DrawingExportUnavailableError();
        }
        return wasm;
      }),
  };
}
