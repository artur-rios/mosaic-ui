import type { DrawingScene } from '@mosaic/core';

import type { ImageFormat } from '../export/image-format';
import type { Theme } from '../theme/theme';

// A drawing exported (UC-27, FR-DG-08): Excalidraw's own SVG or PNG of the scene drawn now, in the theme the canvas shows,
// with the fonts the app serves (./excalidraw-export.ts). Excalidraw is loaded already: the canvas is open.

export interface DrawingExporter {
  renderDrawingSvg: (scene: DrawingScene, theme: Theme) => Promise<string>;
  renderDrawingPng: (scene: DrawingScene, theme: Theme) => Promise<Uint8Array>;
}

/** Where the exporter comes from: ./excalidraw-export.ts, loaded the first time. */
export type DrawingExporterLoader = () => Promise<DrawingExporter>;

const loadExcalidraw: DrawingExporterLoader = () => import('./excalidraw-export');

const encoder = new TextEncoder();

/** The bytes of `scene` as a `format` image in `theme`'s mode. */
export async function exportDrawing(
  scene: DrawingScene,
  theme: Theme,
  format: ImageFormat,
  load: DrawingExporterLoader = loadExcalidraw,
): Promise<Uint8Array> {
  const exporter = await load();
  return format === 'svg'
    ? encoder.encode(await exporter.renderDrawingSvg(scene, theme))
    : exporter.renderDrawingPng(scene, theme);
}
