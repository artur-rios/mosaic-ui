// The CLI's bundle: one CommonJS file, dist/mosaic.cjs, holding the CLI, the core and their dependencies, which
// scripts/build-sea.ts then turns into the single executables. Vite builds it like the app's, so the core's
// bundled migrations (import.meta.glob) and the build-time values (VITE_MOSAIC_API_URL) work the same way.
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    ssr: 'src/main.ts',
    outDir: 'dist',
    emptyOutDir: true,
    target: 'node26',
    minify: false,
    rolldownOptions: {
      // A native add-on cannot be bundled: the executable loads it from beside itself (src/platform/keyring-addon.ts).
      external: ['@napi-rs/keyring'],
      output: { format: 'cjs', entryFileNames: 'mosaic.cjs', codeSplitting: false },
    },
  },
  ssr: { noExternal: true, target: 'node' },
});
