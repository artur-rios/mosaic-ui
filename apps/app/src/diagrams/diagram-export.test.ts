import { describe, expect, it, vi } from 'vitest';

import { DiagramNotDrawnError, exportDiagram, type DiagramExportOptions } from './diagram-export';
import { renderMermaidImage } from './mermaid';

const FLOWCHART = 'flowchart LR\n  A[Start] --> B[Done]';
const decoder = new TextDecoder();

function imageOf(text: string, theme: 'light' | 'dark') {
  const image = renderMermaidImage(text, theme);
  if ('error' in image) {
    throw new Error(image.error);
  }
  return image;
}

describe('exportDiagram (UC-27, FR-DG-07)', () => {
  it("given a valid diagram, when exported as SVG, then the bytes are its image in the theme's colors", async () => {
    // Act
    const bytes = await exportDiagram(FLOWCHART, 'dark', 'svg');

    // Assert
    expect(decoder.decode(bytes)).toBe(imageOf(FLOWCHART, 'dark').svg);
  });

  it('given a valid diagram, when exported as PNG, then its image is rasterized at its size', async () => {
    // Arrange
    const rasterize = vi.fn<NonNullable<DiagramExportOptions['rasterize']>>(() =>
      Promise.resolve(new Uint8Array([137, 80])),
    );

    // Act
    const bytes = await exportDiagram(FLOWCHART, 'light', 'png', { rasterize });

    // Assert
    const image = imageOf(FLOWCHART, 'light');
    expect(bytes).toEqual(new Uint8Array([137, 80]));
    expect(rasterize.mock.calls).toEqual([[image.svg, image.width, image.height]]);
  });

  it('given an invalid diagram, when exported, then it is refused with why (AF-01)', async () => {
    // Act
    const act = exportDiagram('flowchart LR\n  A -->', 'light', 'svg');

    // Assert
    await expect(act).rejects.toBeInstanceOf(DiagramNotDrawnError);
  });
});
