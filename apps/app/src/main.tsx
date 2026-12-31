// The app's entry point: detects the platform, composes its services and renders the app. Everything it calls is
// unit-tested; the end-to-end suite runs this file through the built web app.
import './theme/theme.css';

import { isTauri } from '@tauri-apps/api/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';

import { App } from './app/App';
import { returnFromDropbox } from './app/dropbox-return';
import { askWhereToKeep, pathAfterAnswer } from './app/first-open';
import { createAppContext } from './app/compose';
import { appRoutes } from './app/routes';
import { buildConfig } from './platform/build-config';
import { browserCamera } from './platform/camera-qr-scanner';
import { listenForDeepLinks } from './platform/deep-link';
import { detectPlatform, type PlatformKind } from './platform/detect';
import { createDropboxConnector, dropboxContents, dropboxSetup } from './platform/dropbox-connector';
import { keepingAtStart } from './platform/keeping-choice';
import { createAppServices, type PlatformAdapters } from './platform/services';
import { version } from './platform/version';
import { browserStorage, createWebPlatform } from './platform/web/web-platform';

async function loadPlatform(kind: PlatformKind): Promise<PlatformAdapters> {
  if (kind === 'web') {
    return createWebPlatform({
      storage: browserStorage(navigator),
      indexedDB: globalThis.indexedDB,
      subtle: globalThis.crypto.subtle,
      // The checkout and the customer area open in a tab of their own (UC-72, UC-74).
      billing: window,
      // An insecure page has no lock manager.
      locks: (navigator as { locks?: LockManager }).locks,
      // The pairing QR code is read with the browser's camera (UC-11 step 3); an insecure page has none.
      camera: browserCamera(),
      google: {
        origin: window.location.origin,
        storage: sessionStorage,
        assign: (url) => {
          window.location.assign(url);
        },
      },
      // Dropbox is connected through its page and a redirect back to the app (UC-57), as Google signs in.
      dropbox: {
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
const darkScheme = window.matchMedia('(prefers-color-scheme: dark)');
const root = document.getElementById('root');
const reactRoot = root === null ? null : createRoot(root);

// Back from Dropbox's page (UC-57, the web version): the code is exchanged for the tokens before anything else, and the
// app opens where the connection was asked.
const dropbox = dropboxSetup(buildConfig, platform.fetch, () => platform.openSecureStorage());
const dropboxReturn = await returnFromDropbox({
  pathname: window.location.pathname,
  search: window.location.search,
  session: sessionStorage,
  preferences: localStorage,
  setup: dropbox,
});
if (dropboxReturn !== null) {
  window.history.replaceState(null, '', dropboxReturn.path);
}

// How this device keeps the vault (UC-54): the answer kept, an existing install's server, or asked now, before the app
// is composed with it.
let keeping = await keepingAtStart({
  preferences: localStorage,
  secureStorage: () => platform.openSecureStorage(),
  serverUrl: buildConfig.serverUrl,
});
if (keeping === null) {
  const answer = await askWhereToKeep({
    platform,
    buildConfig,
    preferences: localStorage,
    systemPrefersDark: darkScheme.matches,
    render: (screen) => {
      reactRoot?.render(<StrictMode>{screen}</StrictMode>);
    },
    dropbox: (() => {
      const connector = createDropboxConnector(dropbox, platform.dropboxAuthorization);
      return dropbox === null || connector === null
        ? null
        : { connect: () => connector.connect('first-open'), contents: () => dropboxContents(dropbox) };
    })(),
    dropboxProblem: dropboxReturn?.purpose === 'first-open' ? dropboxReturn.problem : null,
  });
  keeping = answer.keeping;
  const opened = `${window.location.pathname}${window.location.search}`;
  const next = pathAfterAnswer(keeping, opened, answer.remoteContents);
  if (next !== opened) {
    window.history.replaceState(null, '', next);
  }
}
const services = createAppServices({ version, buildConfig, keeping, platform, userAgent: navigator.userAgent });
// A vault kept on the device has its keys and its Inbox before anything reads it (UC-54 step 3). Secure storage that
// cannot be used leaves it locked: its screens say so.
await services.openDeviceVault?.().catch(() => undefined);

/** Calls `handler` when the app comes back into view: the window's focus, or the page made visible again. */
function whenInView(handler: () => void): () => void {
  const visible = () => {
    if (document.visibilityState === 'visible') {
      handler();
    }
  };
  document.addEventListener('visibilitychange', visible);
  window.addEventListener('focus', handler);
  return () => {
    document.removeEventListener('visibilitychange', visible);
    window.removeEventListener('focus', handler);
  };
}

const context = createAppContext(services, {
  storage: localStorage,
  systemPrefersDark: darkScheme.matches,
  userAgent: navigator.userAgent,
  reload: () => {
    window.location.reload();
  },
  onOnline: (handler) => {
    window.addEventListener('online', handler);
    return () => {
      window.removeEventListener('online', handler);
    };
  },
  // The subscription is read again when the app comes back into view after the checkout or the customer area (UC-74).
  onReturn: whenInView,
  // The installed apps compare their vault folder with the index when they come back to the foreground (UC-17): another
  // app may have changed it meanwhile. Android's resume makes the page visible again. The browser's vault no other app
  // reaches.
  ...(platform.kind === 'web' ? {} : { onForeground: whenInView }),
});
// Back from Dropbox's page to go on with a move, or to follow one (UC-57): the move goes on to Dropbox, or this device
// follows the vault there. Connecting again needs nothing more: the settings read the tokens kept.
if (dropboxReturn?.connected === true && dropboxReturn.purpose === 'move') {
  void context.stores.move?.getState().dropboxConnected();
}
if (dropboxReturn?.connected === true && dropboxReturn.purpose === 'follow') {
  void context.stores.movedVault.getState().followToDropbox();
}
darkScheme.addEventListener('change', (event) => {
  context.stores.theme.getState().systemChanged(event.matches);
});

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

if (reactRoot !== null) {
  reactRoot.render(
    <StrictMode>
      <App router={router} context={context} />
    </StrictMode>,
  );
}
