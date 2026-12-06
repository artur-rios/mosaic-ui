import { DrawingInvalidError, emptyDrawing, type DrawingScene } from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import type { Theme } from '../theme/theme';
import { drawingPreview, type DrawingRendererLoader } from './drawing-preview';

// A drawing's preview in a note (UC-26 step 3, FR-DG-06): the SVG Excalidraw exports of it, in the theme's colors.

const encoder = new TextEncoder();

function drawing(elements: Record<string, unknown>[]): Uint8Array {
  return encoder.encode(JSON.stringify({ type: 'excalidraw', elements, appState: {}, files: {} }));
}

function renderer() {
  const render = vi.fn((scene: DrawingScene, theme: Theme) =>
    Promise.resolve(`<svg data-theme="${theme}" data-count="${String(scene.elements.length)}"></svg>`),
  );
  const load: DrawingRendererLoader = vi.fn(() => Promise.resolve({ renderDrawingSvg: render }));
  return { render, load };
}

describe('drawingPreview', () => {
  it('given a drawing and a theme, when previewed, then answers the SVG drawn of its scene in that theme', async () => {
    // Arrange
    const { render, load } = renderer();

    // Act
    const svg = await drawingPreview(drawing([{ type: 'rectangle' }]), 'dark', load);

    // Assert
    expect(svg).toBe('<svg data-theme="dark" data-count="1"></svg>');
    expect(render).toHaveBeenCalledWith({ elements: [{ type: 'rectangle' }], appState: {}, files: {} }, 'dark');
  });

  it('given the same drawing in the same theme again, when previewed, then it is not drawn again', async () => {
    // Arrange
    const { render, load } = renderer();
    const bytes = drawing([{ type: 'ellipse', id: 'same' }]);

    // Act
    await drawingPreview(bytes, 'light', load);
    await drawingPreview(bytes.slice(), 'light', load);
    await drawingPreview(bytes, 'dark', load);

    // Assert
    expect(render).toHaveBeenCalledTimes(2);
  });

  it('given a file that is no drawing, when previewed, then it fails as invalid and nothing is drawn (AF-02)', async () => {
    // Arrange
    const { render, load } = renderer();

    // Act
    const preview = drawingPreview(encoder.encode('not json'), 'light', load);

    // Assert
    await expect(preview).rejects.toBeInstanceOf(DrawingInvalidError);
    expect(render).not.toHaveBeenCalled();
  });

  it('given a drawing Excalidraw fails to draw, when previewed again, then it is drawn again rather than kept failed', async () => {
    // Arrange
    const render = vi
      .fn<(scene: DrawingScene, theme: Theme) => Promise<string>>()
      .mockRejectedValueOnce(new Error('font'))
      .mockResolvedValueOnce('<svg></svg>');
    const load: DrawingRendererLoader = () => Promise.resolve({ renderDrawingSvg: render });
    const bytes = drawing([{ type: 'diamond', id: 'retry' }]);

    // Act
    const first = drawingPreview(bytes, 'light', load);
    await expect(first).rejects.toThrow('font');
    const second = await drawingPreview(bytes, 'light', load);

    // Assert
    expect(second).toBe('<svg></svg>');
  });

  it('given many drawings, when previewed, then the oldest leave the cache and are drawn again when asked', async () => {
    // Arrange
    const { render, load } = renderer();
    const first = drawing([{ type: 'line', id: 'first' }]);

    // Act
    await drawingPreview(first, 'light', load);
    for (let index = 0; index < 20; index++) {
      await drawingPreview(drawing([{ type: 'line', id: `n${String(index)}` }]), 'light', load);
    }
    await drawingPreview(first, 'light', load);

    // Assert
    expect(render).toHaveBeenCalledTimes(22);
  });

  it('given an empty drawing, when previewed, then it is drawn too', async () => {
    // Arrange
    const { load } = renderer();

    // Act
    const svg = await drawingPreview(emptyDrawing(), 'light', load);

    // Assert
    expect(svg).toContain('data-count="0"');
  });
});
