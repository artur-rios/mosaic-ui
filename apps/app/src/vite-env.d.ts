/// <reference types="vite/client" />

// The build-time values the app reads (Operations & Infrastructure Document §3): all public.
interface ImportMetaEnv {
  readonly VITE_MOSAIC_API_URL?: string;
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  readonly VITE_GOOGLE_DESKTOP_CLIENT_ID?: string;
  readonly VITE_GOOGLE_DESKTOP_CLIENT_SECRET?: string;
  readonly VITE_DROPBOX_APP_KEY?: string;
  readonly VITE_MICROSOFT_CLIENT_ID?: string;
  /** `true` only in the end-to-end suite's build: it exposes platform/e2e-hooks.ts as `window.__mosaicE2E`. */
  readonly VITE_MOSAIC_E2E_HOOKS?: string;
}
