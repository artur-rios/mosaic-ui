import { MosaicError } from '@mosaic/core';

import { rasterizeSvg } from '../export/rasterize-svg';
import type { ImageFormat } from '../export/image-format';
import type { Theme } from '../theme/theme';

// A Mermaid diagram exported (UC-27, FR-DG-07): its image as ./mermaid.ts draws it for a file, in the theme it shows in,
// as SVG, or rasterized to PNG in the web view. Pele is loaded already: only a diagram shown offers its export.

/** AF-01: the diagram's text cannot be drawn, so there is nothing to export. */
export class DiagramNotDrawnError extends MosaicError {
  constructor(message = 'The diagram cannot be drawn, so it cannot be exported.') {
    super('diagram-not-drawn', message);
  }
}

export interface DiagramExportOptions {
  rasterize?: (svg: string, width: number, height: number) => Promise<Uint8Array>;
}

const encoder = new TextEncoder();

/** The bytes of the diagram of `text` as a `format` image in `theme`'s colors; DiagramNotDrawnError when it is invalid. */
export async function exportDiagram(
  text: string,
  theme: Theme,
  format: ImageFormat,
  { rasterize = rasterizeSvg }: DiagramExportOptions = {},
): Promise<Uint8Array> {
  const { renderMermaidImage } = await import('./mermaid');
  const image = renderMermaidImage(text, theme);
  if ('error' in image) {
    throw new DiagramNotDrawnError();
  }
  return format === 'svg' ? encoder.encode(image.svg) : rasterize(image.svg, image.width, image.height);
}
