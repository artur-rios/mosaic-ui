import { describe, expect, it, vi } from 'vitest';

const exportToSvg = vi.fn<(options: unknown) => Promise<SVGSVGElement>>(() => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '10');
  return Promise.resolve(svg);
});

const exportToBlob = vi.fn<(options: unknown) => Promise<Blob>>(() =>
  Promise.resolve(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })),
);

vi.mock('@excalidraw/excalidraw', () => ({ exportToSvg, exportToBlob }));

const { renderDrawingPng, renderDrawingSvg } = await import('./excalidraw-export');

describe('renderDrawingSvg', () => {
  it.each([
    ['light', false],
    ['dark', true],
  ] as const)(
    "given a scene in the %s theme, when drawn, then Excalidraw exports it on its background, in the theme's mode, without embeds",
    async (theme, dark) => {
      // Arrange
      const scene = { elements: [{ type: 'rectangle' }], appState: { viewBackgroundColor: '#fff' }, files: {} };

      // Act
      const svg = await renderDrawingSvg(scene, theme);

      // Assert
      expect(svg).toContain('<svg');
      expect(svg).toContain('width="10"');
      expect(exportToSvg).toHaveBeenLastCalledWith({
        elements: scene.elements,
        appState: { viewBackgroundColor: '#fff', exportBackground: true, exportWithDarkMode: dark },
        files: {},
        exportPadding: 16,
        renderEmbeddables: false,
      });
      expect((window as Window & { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH).toBe(
        `${window.location.origin}/excalidraw-assets/`,
      );
    },
  );
});

describe('renderDrawingPng (UC-27, FR-DG-08)', () => {
  it.each([
    ['light', false],
    ['dark', true],
  ] as const)(
    "given a scene in the %s theme, when drawn as PNG, then Excalidraw draws it at twice its size on its background, in the theme's mode, the scene left out",
    async (theme, dark) => {
      // Arrange
      const scene = {
        elements: [{ type: 'ellipse' }],
        appState: { viewBackgroundColor: '#fff', exportEmbedScene: true },
        files: {},
      };

      // Act
      const png = await renderDrawingPng(scene, theme);

      // Assert
      expect(png).toEqual(new Uint8Array([137, 80, 78, 71]));
      const { getDimensions, ...options } = exportToBlob.mock.lastCall?.[0] as {
        getDimensions: (width: number, height: number) => unknown;
      } & Record<string, unknown>;
      expect(options).toEqual({
        elements: scene.elements,
        appState: {
          viewBackgroundColor: '#fff',
          exportBackground: true,
          exportWithDarkMode: dark,
          exportEmbedScene: false,
        },
        files: {},
        exportPadding: 16,
        mimeType: 'image/png',
      });
      expect(getDimensions(100, 50.5)).toEqual({ width: 200, height: 101, scale: 2 });
    },
  );
});
