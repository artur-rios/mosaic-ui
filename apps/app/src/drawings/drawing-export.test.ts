import { describe, expect, it, vi } from 'vitest';

import { exportDrawing } from './drawing-export';

const SCENE = { elements: [{ type: 'rectangle' }], appState: {}, files: {} };

function loader() {
  const renderDrawingSvg = vi.fn(() => Promise.resolve('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));
  const renderDrawingPng = vi.fn(() => Promise.resolve(new Uint8Array([137, 80])));
  return { load: () => Promise.resolve({ renderDrawingSvg, renderDrawingPng }), renderDrawingSvg, renderDrawingPng };
}

describe('exportDrawing (UC-27, FR-DG-08)', () => {
  it("given a drawing, when exported as SVG, then the bytes are Excalidraw's SVG of it in the theme", async () => {
    // Arrange
    const excalidraw = loader();

    // Act
    const bytes = await exportDrawing(SCENE, 'dark', 'svg', excalidraw.load);

    // Assert
    expect(new TextDecoder().decode(bytes)).toBe('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(excalidraw.renderDrawingSvg).toHaveBeenCalledWith(SCENE, 'dark');
  });

  it("given a drawing, when exported as PNG, then the bytes are Excalidraw's PNG of it in the theme", async () => {
    // Arrange
    const excalidraw = loader();

    // Act
    const bytes = await exportDrawing(SCENE, 'light', 'png', excalidraw.load);

    // Assert
    expect(bytes).toEqual(new Uint8Array([137, 80]));
    expect(excalidraw.renderDrawingPng).toHaveBeenCalledWith(SCENE, 'light');
  });
});
