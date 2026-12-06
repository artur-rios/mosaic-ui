import { describe, expect, it } from 'vitest';

import { EXCALIDRAW_ASSETS_PATH, serveExcalidrawAssetsFromApp } from './excalidraw-assets';

describe('serveExcalidrawAssetsFromApp', () => {
  it("given a page, when Excalidraw's assets are set, then they are the app's own folder from its origin (NFR-19)", () => {
    // Arrange
    const page = { location: { origin: 'tauri://localhost' } } as Window & { EXCALIDRAW_ASSET_PATH?: string };

    // Act
    serveExcalidrawAssetsFromApp(page);

    // Assert
    expect(page.EXCALIDRAW_ASSET_PATH).toBe('tauri://localhost/excalidraw-assets/');
    expect(EXCALIDRAW_ASSETS_PATH).toBe('/excalidraw-assets/');
  });
});
