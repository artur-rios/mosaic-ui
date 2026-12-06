import { exportToBlob, exportToSvg } from '@excalidraw/excalidraw';
import type { DrawingScene } from '@mosaic/core';

import { PNG_SCALE } from '../export/rasterize-svg';
import type { Theme } from '../theme/theme';
import { serveExcalidrawAssetsFromApp } from './excalidraw-assets';

// Excalidraw's export of a drawing to SVG (UC-26 step 3, UC-27) and to PNG (UC-27, FR-DG-08), loaded with the first
// preview or export: Excalidraw restores the scene as it would load it, and draws it with its fonts, read from the app's
// own folder of them (NFR-19), inlined in the SVG. Embedded web pages are never drawn; Mosaic keeps none
// (validateEmbeddable is off in the canvas).

serveExcalidrawAssetsFromApp();

/**
 * Excalidraw's exportToSvg, as Mosaic calls it: its own types name a package (`@excalidraw/utils`) the published one
 * does not ship, so they are written here. Excalidraw restores the scene first, as it does a file it loads.
 */
type ExportToSvg = (options: {
  elements: readonly Record<string, unknown>[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
  exportPadding: number;
  renderEmbeddables: boolean;
}) => Promise<SVGSVGElement>;

/** Excalidraw's exportToBlob, as Mosaic calls it (see ExportToSvg). */
type ExportToBlob = (options: {
  elements: readonly Record<string, unknown>[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
  exportPadding: number;
  mimeType: string;
  getDimensions: (width: number, height: number) => { width: number; height: number; scale: number };
}) => Promise<Blob>;

const exportDrawing = exportToSvg as unknown as ExportToSvg;
const exportDrawingBlob = exportToBlob as unknown as ExportToBlob;

/** The space around the drawing in its image, as Excalidraw's own export leaves. */
const EXPORT_PADDING = 16;

/** The drawing's scene as a standalone SVG on its background, in the theme's mode. */
export async function renderDrawingSvg(scene: DrawingScene, theme: Theme): Promise<string> {
  const svg = await exportDrawing({
    elements: scene.elements,
    appState: { ...scene.appState, exportBackground: true, exportWithDarkMode: theme === 'dark' },
    files: scene.files,
    exportPadding: EXPORT_PADDING,
    renderEmbeddables: false,
  });
  return new XMLSerializer().serializeToString(svg);
}

/**
 * The drawing's scene as a PNG on its background, in the theme's mode, at twice its size as the diagrams' (UC-27). The
 * scene itself is not written into the image, whatever the file asks: the image is a picture, not a copy of the drawing.
 */
export async function renderDrawingPng(scene: DrawingScene, theme: Theme): Promise<Uint8Array> {
  const png = await exportDrawingBlob({
    elements: scene.elements,
    appState: {
      ...scene.appState,
      exportBackground: true,
      exportWithDarkMode: theme === 'dark',
      exportEmbedScene: false,
    },
    files: scene.files,
    exportPadding: EXPORT_PADDING,
    mimeType: 'image/png',
    getDimensions: (width, height) => ({
      width: Math.ceil(width * PNG_SCALE),
      height: Math.ceil(height * PNG_SCALE),
      scale: PNG_SCALE,
    }),
  });
  return new Uint8Array(await png.arrayBuffer());
}
