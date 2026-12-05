// The app's entry point: detects the platform, composes its services and renders the app. Everything it calls is
// unit-tested; the end-to-end suite runs this file through the built web app.
import './theme/theme.css';

import { isTauri } from '@tauri-apps/api/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';

import { App } from './app/App';
import { createAppContext } from './app/compose';
import { appRoutes } from './app/routes';
import { buildConfig } from './platform/build-config';
import { listenForDeepLinks } from './platform/deep-link';
import { detectPlatform, type PlatformKind } from './platform/detect';
import { createAppServices, type PlatformAdapters } from './platform/services';
import { version } from './platform/version';
import { browserStorage, createWebPlatform } from './platform/web/web-platform';

async function loadPlatform(kind: PlatformKind): Promise<PlatformAdapters> {
  if (kind === 'web') {
    return createWebPlatform({
      storage: browserStorage(navigator),
      indexedDB: globalThis.indexedDB,
      subtle: globalThis.crypto.subtle,
      // An insecure page has no lock manager.
      locks: (navigator as { locks?: LockManager }).locks,
      google: {
        origin: window.location.origin,
        storage: sessionStorage,
        assign: (url) => {
          window.location.assign(url);
        },
      },
    });
  }
  // Only the Tauri shell loads its plugins' code.
  const [{ createTauriPlatform }, { loadTauriModules }] = await Promise.all([
    import('./platform/tauri/tauri-platform'),
    import('./platform/tauri/tauri-modules'),
  ]);
  return createTauriPlatform(kind, loadTauriModules(localStorage));
}

const platform = await loadPlatform(detectPlatform({ isTauri: isTauri(), userAgent: navigator.userAgent }));
const services = createAppServices({ version, buildConfig, platform });

const darkScheme = window.matchMedia('(prefers-color-scheme: dark)');
const context = createAppContext(services, {
  storage: localStorage,
  systemPrefersDark: darkScheme.matches,
  userAgent: navigator.userAgent,
  onOnline: (handler) => {
    window.addEventListener('online', handler);
    return () => {
      window.removeEventListener('online', handler);
    };
  },
});
darkScheme.addEventListener('change', (event) => {
  context.stores.theme.getState().systemChanged(event.matches);
});

// The end-to-end journeys' way to the vault's sync (platform/e2e-hooks.ts): only in a build made for them. Vite
// replaces the condition at build time, so every other build drops the module.
if (import.meta.env.VITE_MOSAIC_E2E_HOOKS === 'true' && services.sync !== null) {
  const engine = services.sync;
  void import('./platform/e2e-hooks').then(({ e2eHooks }) => {
    (window as { __mosaicE2E?: unknown }).__mosaicE2E = e2eHooks(engine);
  });
}

const router = createBrowserRouter(appRoutes);

if (platform.kind === 'web') {
  // The progressive web app's service worker (IR-14), which caches the app for offline use.
  void import('virtual:pwa-register').then(({ registerSW }) => registerSW({ immediate: true }));
} else {
  // The installed apps open Heimdall's password-reset and invitation links themselves (IR-18).
  void import('@tauri-apps/plugin-deep-link').then((links) =>
    listenForDeepLinks(links, (route) => router.navigate(route)),
  );
}

const root = document.getElementById('root');
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <App router={router} context={context} />
    </StrictMode>,
  );
}
