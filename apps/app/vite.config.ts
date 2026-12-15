// The app's build: one Vite and React front end for every platform. `npm run dev` serves it in a browser (the web
// version), `npx tauri dev` and `npx tauri android dev` serve it to the Tauri shell, and `npm run build` writes
// dist/, which Tauri bundles and the web image serves. Only VITE_* values reach the bundle, and all of them are
// public (Operations & Infrastructure Document §3).
import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

import { EXCALIDRAW_ASSETS_FOLDER, EXCALIDRAW_LOCALES_FOLDER, excalidrawAssets } from './scripts/excalidraw-assets';
import { publicPages } from './scripts/public-pages';

// Set by `tauri android dev` so that a device reaches the dev server over the network.
const tauriDevHost = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [
    react(),
    // Excalidraw's fonts, served by the app: nothing of a drawing loads from outside (UC-26, NFR-19).
    excalidrawAssets(),
    // The web host's public pages (FR-BL-13, IR-14), static HTML from the app's own components: pages/<page>.html, which
    // nginx serves at /<page>, and the dev server too.
    publicPages(),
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
        // SQLite's WebAssembly is part of the app: cached with it. So are Excalidraw and its fonts for Latin text, so
        // a drawing shows offline (UC-26); its CJK font, Xiaolai (13 MB in 200 files), is cached as it is used instead.
        globPatterns: ['**/*.{js,css,html,svg,png,wasm,webmanifest,woff2}'],
        // Excalidraw's languages other than English are never loaded: not cached either.
        globIgnores: [`${EXCALIDRAW_ASSETS_FOLDER}/fonts/Xiaolai/**`, `${EXCALIDRAW_LOCALES_FOLDER}/**`],
        runtimeCaching: [
          {
            urlPattern: ({ sameOrigin, url }) =>
              sameOrigin && url.pathname.startsWith(`/${EXCALIDRAW_ASSETS_FOLDER}/fonts/Xiaolai/`),
            handler: 'CacheFirst',
            options: { cacheName: 'excalidraw-cjk-fonts', expiration: { maxEntries: 250 } },
          },
        ],
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        navigateFallback: '/index.html',
        // The web image's own pages and its health check are not the app's routes.
        navigateFallbackDenylist: [
          /^\/healthz$/u,
          /^\/(features|prices|terms|refund-policy|privacy)(\/|$)/u,
          // Paddle's checkout page (UC-72): always the web host's, never the app's shell.
          /^\/checkout(\/|$)/u,
        ],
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
  resolve: {
    // Excalidraw's Mermaid conversion, and Mermaid with it, stay out of the app (UC-26): see src/drawings/no-mermaid.ts.
    // npm installs a stand-in in its place (apps/app/stubs/no-mermaid-to-excalidraw); the alias keeps it out of the
    // bundle even if the real package comes back with a new Excalidraw.
    alias: {
      '@excalidraw/mermaid-to-excalidraw': fileURLToPath(new URL('./src/drawings/no-mermaid.ts', import.meta.url)),
    },
  },
  // The SQLite worker (src/platform/web/sqlite.worker.ts) is a module worker, and SQLite in WebAssembly finds its
  // .wasm beside its own module, which Vite's dependency pre-bundling would move.
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // The app, and the web host's checkout page (UC-72), which opens Paddle's checkout: a page of its own, so the
    // stricter policy of the app's pages never admits Paddle.js (web/nginx.conf).
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        checkout: fileURLToPath(new URL('./checkout.html', import.meta.url)),
      },
    },
  },
});
