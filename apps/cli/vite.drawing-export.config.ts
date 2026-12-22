// `mosaic drawing export`'s renderer (UC-27): src/drawings/render.ts with jsdom, Excalidraw and resvg, bundled on its own
// as dist/drawing-export.cjs, so the other commands never parse it (src/drawings/load-renderer.ts runs it). The bundle's
// build also writes what the renderer draws with under dist/drawing-assets, and the list of both for the executables,
// dist/drawing-assets.json; scripts/drawing-bundle.ts keeps the renderer from reaching outside the executable (NFR-19).
// Run after the CLI's own bundle (vite.config.ts), which empties dist/: `npm run build:cli` runs both.
import { defineConfig } from 'vite';

import { drawingBundle, NO_MERMAID } from './scripts/drawing-bundle';

export default defineConfig({
  plugins: [drawingBundle()],
  resolve: {
    // Excalidraw's Mermaid conversion, and Mermaid with it, stay out (UC-26), as the app keeps them.
    alias: { '@excalidraw/mermaid-to-excalidraw': NO_MERMAID },
  },
  build: {
    ssr: 'src/drawings/render.ts',
    outDir: 'dist',
    emptyOutDir: false,
    target: 'node26',
    minify: false,
    rolldownOptions: {
      // jsdom draws on @napi-rs/canvas when it can load it: the renderer is given none, and needs no canvas.
      external: ['@napi-rs/canvas'],
      output: { format: 'cjs', entryFileNames: 'drawing-export.cjs', codeSplitting: false },
    },
  },
  ssr: { noExternal: true, target: 'node' },
});
