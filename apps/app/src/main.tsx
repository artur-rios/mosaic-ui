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
import { detectPlatform } from './platform/detect';
import { createAppServices } from './platform/services';
import { version } from './platform/version';
import { browserStorage, createWebPlatform } from './platform/web/web-platform';

const kind = detectPlatform({ isTauri: isTauri(), userAgent: navigator.userAgent });
const platform = {
  ...createWebPlatform({
    storage: browserStorage(navigator),
    indexedDB: globalThis.indexedDB,
    subtle: globalThis.crypto.subtle,
  }),
  kind,
};
const services = createAppServices({ version, buildConfig, platform });

const darkScheme = window.matchMedia('(prefers-color-scheme: dark)');
const context = createAppContext(services, { storage: localStorage, systemPrefersDark: darkScheme.matches });
darkScheme.addEventListener('change', (event) => {
  context.stores.theme.getState().systemChanged(event.matches);
});

const root = document.getElementById('root');
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <App router={createBrowserRouter(appRoutes)} context={context} />
    </StrictMode>,
  );
}
