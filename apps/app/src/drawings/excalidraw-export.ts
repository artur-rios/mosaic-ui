import { exportToSvg } from '@excalidraw/excalidraw';
import type { DrawingScene } from '@mosaic/core';

import type { Theme } from '../theme/theme';
import { serveExcalidrawAssetsFromApp } from './excalidraw-assets';

// Excalidraw's export of a drawing to SVG (UC-26 step 3), loaded with the first preview: Excalidraw restores the scene
// as it would load it, and draws it with its fonts inlined, read from the app's own folder of them (NFR-19). Embedded
// web pages are never drawn; Mosaic keeps none (validateEmbeddable is off in the canvas).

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

const exportDrawing = exportToSvg as unknown as ExportToSvg;

/** The drawing's scene as a standalone SVG on its background, in the theme's mode. */
export async function renderDrawingSvg(scene: DrawingScene, theme: Theme): Promise<string> {
  const svg = await exportDrawing({
    elements: scene.elements,
    appState: { ...scene.appState, exportBackground: true, exportWithDarkMode: theme === 'dark' },
    files: scene.files,
    exportPadding: 16,
    renderEmbeddables: false,
  });
  return new XMLSerializer().serializeToString(svg);
}
