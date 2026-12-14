import type { DrawingScene } from '@mosaic/core';
import { renderMermaidImage } from '@mosaic/core/diagrams';

import { openBrowser } from './browser';
import type { DiagramImage, DrawingAssets, ImageFormat } from './drawing-assets';
import { rasterize, rasterizeDiagram } from './rasterize';

// `mosaic drawing export`'s images (UC-27, FR-DG-08), loaded by that command alone: Excalidraw draws the scene as an
// SVG, as the app's export does, with the fonts it uses inlined; resvg draws that SVG as a PNG at twice its size. This
// module brings jsdom, Excalidraw and resvg with it, so the CLI loads it only to export (services.ts).

/** Excalidraw's exportToSvg, as Mosaic calls it (the app's src/drawings/excalidraw-export.ts says why it is typed here). */
type ExportToSvg = (options: {
  elements: readonly Record<string, unknown>[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
  exportPadding: number;
  renderEmbeddables: boolean;
}) => Promise<Element>;

/** The space around the drawing in its image, as Excalidraw's own export and the app's leave. */
const EXPORT_PADDING = 16;

/** A font declared at an address rather than inlined: one the CLI does not hold, which the image goes without. */
const FONT_AT_ADDRESS = /@font-face\s*\{[^}]*src:\s*url\((?!data:)[^)]*\)[^}]*\}/gu;

/** The scene as a standalone SVG on its background, light: Excalidraw restores it first, as a file it loads. */
async function drawingSvg(scene: DrawingScene, assets: DrawingAssets): Promise<string> {
  const browser = openBrowser();
  return browser.run(assets, async () => {
    const { exportToSvg } = (await import('@excalidraw/excalidraw')) as unknown as { exportToSvg: ExportToSvg };
    const svg = await exportToSvg({
      elements: scene.elements,
      appState: { ...scene.appState, exportBackground: true, exportWithDarkMode: false },
      files: scene.files,
      exportPadding: EXPORT_PADDING,
      renderEmbeddables: false,
    });
    // Excalidraw sets `xmlns` as an attribute too, which jsdom's serializer would write twice.
    svg.removeAttribute('xmlns');
    return browser.serialize(svg).replace(FONT_AT_ADDRESS, '');
  });
}

/** The drawing's scene as an image in `format`: an SVG's UTF-8, or a PNG's bytes. */
export async function renderDrawing(
  scene: DrawingScene,
  format: ImageFormat,
  assets: DrawingAssets,
): Promise<Uint8Array> {
  const svg = await drawingSvg(scene, assets);
  return format === 'svg' ? new TextEncoder().encode(svg) : rasterize(svg, openBrowser().fontFaces, assets);
}

/**
 * A Mermaid diagram's text as an image in `format` (UC-27, FR-DG-07): drawn by Pele, as the app draws it, light, on its
 * background; an SVG's UTF-8, or a PNG at twice its size. Text that is no diagram answers why, as the app shows it.
 */
export async function renderDiagram(text: string, format: ImageFormat, assets: DrawingAssets): Promise<DiagramImage> {
  const drawn = renderMermaidImage(text, 'light');
  if ('error' in drawn) {
    return { error: drawn.error };
  }
  return { image: format === 'svg' ? new TextEncoder().encode(drawn.svg) : await rasterizeDiagram(drawn.svg, assets) };
}
