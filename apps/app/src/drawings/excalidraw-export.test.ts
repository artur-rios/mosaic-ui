import { describe, expect, it, vi } from 'vitest';

const exportToSvg = vi.fn<(options: unknown) => Promise<SVGSVGElement>>(() => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '10');
  return Promise.resolve(svg);
});

vi.mock('@excalidraw/excalidraw', () => ({ exportToSvg }));

const { renderDrawingSvg } = await import('./excalidraw-export');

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
