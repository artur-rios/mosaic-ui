import type { DrawingScene } from '@mosaic/core';

// What `mosaic drawing export` (UC-27, FR-DG-08) makes images of drawings with. The executable holds it all (see
// sea-assets.ts): it fetches nothing, from anywhere (NFR-19).

/**
 * Where Excalidraw is told its assets are (`window.EXCALIDRAW_ASSET_PATH`, and its CDN fallback in the bundle): an
 * address of the CLI's own, with no host, which src/drawings/browser.ts answers from the assets.
 */
export const ASSET_BASE = 'mosaic-assets:/excalidraw/';

/** The image formats a drawing exports to. */
export const IMAGE_FORMATS = ['png', 'svg'] as const;
export type ImageFormat = (typeof IMAGE_FORMATS)[number];

/** A PNG is drawn at twice the drawing's size, as the app's (UC-27). */
export const PNG_SCALE = 2;

/** The files the images are drawn with. */
export interface DrawingAssets {
  /**
   * One of Excalidraw's fonts, by its path under Excalidraw's `fonts/` folder (`Excalifont/Excalifont-Regular-….woff2`),
   * as Excalidraw inlines it in an SVG; null when the CLI has none there (its CJK font).
   */
  font(path: string): Promise<Uint8Array | null>;
  /** The same font as TrueType, for the PNG renderer; null when the CLI has none there. */
  trueTypeFont(path: string): Promise<Uint8Array | null>;
  /** resvg's WebAssembly module, which draws an SVG as a PNG. */
  resvg(): Promise<Uint8Array>;
}

/** src/drawings/render.ts's renderDrawing: the scene as an image in `format`, drawn with `assets`. */
export type RenderDrawing = (scene: DrawingScene, format: ImageFormat, assets: DrawingAssets) => Promise<Uint8Array>;

/** A Mermaid diagram drawn (UC-27, FR-DG-07): its image's bytes, or why its text cannot be drawn. */
export type DiagramImage = { image: Uint8Array } | { error: string };

/** src/drawings/render.ts's renderDiagram: a Mermaid diagram's text as an image in `format`. */
export type RenderDiagram = (text: string, format: ImageFormat, assets: DrawingAssets) => Promise<DiagramImage>;

/** What the renderer bundle exports. */
export interface Renderer {
  renderDrawing: RenderDrawing;
  renderDiagram: RenderDiagram;
}

/** Draws a Mermaid diagram's text as an image. */
export interface DiagramImages {
  render(text: string, format: ImageFormat): Promise<DiagramImage>;
}

/** Draws a drawing's scene as an image. */
export interface DrawingImages {
  render(scene: DrawingScene, format: ImageFormat): Promise<Uint8Array>;
}

/** A WOFF2 font's path with `.ttf` in place of `.woff2`. */
export function trueTypePath(path: string): string {
  return path.replace(/\.woff2$/u, '.ttf');
}

/** The keys the executable holds the assets under (src/drawings/sea-assets.ts, scripts/drawing-bundle.ts). */
export const SEA_KEYS = {
  font: (path: string) => `excalidraw/fonts/${path}`,
  trueTypeFont: (path: string) => `excalidraw/fonts/${trueTypePath(path)}`,
  resvg: 'resvg.wasm',
  /** src/drawings/render.ts and what it brings (jsdom, Excalidraw, resvg), bundled on its own. */
  renderer: 'drawing-export.cjs',
} as const;
