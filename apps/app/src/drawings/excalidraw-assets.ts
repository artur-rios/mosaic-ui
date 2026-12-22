// Where Excalidraw loads its fonts from (UC-26, NFR-19): the app's own folder of them, which the build fills
// (scripts/excalidraw-assets.ts). Set before Excalidraw draws anything; it reads the address each time it loads a font.

/** The folder of Excalidraw's assets, from the app's origin. */
export const EXCALIDRAW_ASSETS_PATH = '/excalidraw-assets/';

type PageWithAssets = Pick<Window, 'location'> & { EXCALIDRAW_ASSET_PATH?: string | string[] };

/** Points Excalidraw at the app's folder of its assets on `page`. */
export function serveExcalidrawAssetsFromApp(page: PageWithAssets = window): void {
  page.EXCALIDRAW_ASSET_PATH = `${page.location.origin}${EXCALIDRAW_ASSETS_PATH}`;
}
