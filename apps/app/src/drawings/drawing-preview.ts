import { parseDrawing, type DrawingScene } from '@mosaic/core';

import type { Theme } from '../theme/theme';

// A drawing's preview in a note (UC-26 step 3, FR-DG-06): the SVG Excalidraw exports of its scene, in the theme's
// colors. Excalidraw loads with the first preview or canvas shown, not with the app (./excalidraw-export.ts). The SVG
// is shown as an image (../editor/embeds.ts), which runs no script and loads nothing, whatever the file holds (NFR-19).

/** Draws a drawing's scene as a standalone SVG, its fonts in it. */
export type DrawingSvgRenderer = (scene: DrawingScene, theme: Theme) => Promise<string>;

/** Where the renderer comes from: ./excalidraw-export.ts, loaded the first time. */
export type DrawingRendererLoader = () => Promise<{ renderDrawingSvg: DrawingSvgRenderer }>;

const loadExcalidraw: DrawingRendererLoader = () => import('./excalidraw-export');

/** The previews drawn most recently, by theme and file: the same drawing in another view is not drawn again. */
const CACHE_SIZE = 16;
const cache = new Map<string, Promise<string>>();

const decoder = new TextDecoder();

/**
 * The SVG of the drawing whose file is `bytes`, in `theme`; DrawingInvalidError when the file is no drawing (AF-02),
 * which is then not drawn at all.
 */
export async function drawingPreview(
  bytes: Uint8Array,
  theme: Theme,
  load: DrawingRendererLoader = loadExcalidraw,
): Promise<string> {
  const scene = parseDrawing(bytes);
  const key = `${theme}\n${decoder.decode(bytes)}`;
  const known = cache.get(key);
  if (known !== undefined) {
    // The most recent last, so the oldest leaves first.
    cache.delete(key);
    cache.set(key, known);
    return known;
  }
  const drawn = load().then((module) => module.renderDrawingSvg(scene, theme));
  cache.set(key, drawn);
  // A failure is not kept: the next time it is drawn again.
  drawn.catch(() => {
    if (cache.get(key) === drawn) {
      cache.delete(key);
    }
  });
  while (cache.size > CACHE_SIZE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    cache.delete(oldest);
  }
  return drawn;
}
