// The app's build: one Vite and React front end for every platform. `npm run dev` serves it in a browser (the web
// version), `npx tauri dev` and `npx tauri android dev` serve it to the Tauri shell, and `npm run build` writes
// dist/, which Tauri bundles and the web image serves. Only VITE_* values reach the bundle, and all of them are
// public (Operations & Infrastructure Document §3).
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Set by `tauri android dev` so that a device reaches the dev server over the network.
const tauriDevHost = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [
    react(),
    // The web version is a progressive web app (IR-14): installable, and cached by its service worker so it opens
    // offline. main.tsx registers the worker in the browser only, never in the Tauri shell. A new version waits until
    // every tab of the old one is closed, so no tab is reloaded under someone's typing.
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: 'Mosaic',
        short_name: 'Mosaic',
        description: 'Notes, drawings, tasks and a Pomodoro, end-to-end encrypted.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: '#1f2a44',
        background_color: '#1f2a44',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        // SQLite's WebAssembly is part of the app: cached with it.
        globPatterns: ['**/*.{js,css,html,svg,png,wasm,webmanifest}'],
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        navigateFallback: '/index.html',
        // The web image's own pages and its health check are not the app's routes.
        navigateFallbackDenylist: [/^\/healthz$/u, /^\/(features|prices|terms|refund-policy|privacy)(\/|$)/u],
      },
    }),
  ],
  // Tauri prints its own output: keep Vite's on screen.
  clearScreen: false,
  server: {
    // The port src-tauri/tauri.conf.json's devUrl names.
    port: 1420,
    strictPort: true,
    host: tauriDevHost ?? false,
    ws: tauriDevHost === undefined ? undefined : { protocol: 'ws', host: tauriDevHost, port: 1421 },
    watch: { ignored: ['**/src-tauri/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  // The SQLite worker (src/platform/web/sqlite.worker.ts) is a module worker, and SQLite in WebAssembly finds its
  // .wasm beside its own module, which Vite's dependency pre-bundling would move.
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
