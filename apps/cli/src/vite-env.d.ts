/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_MOSAIC_API_URL?: string;
  readonly VITE_GOOGLE_DESKTOP_CLIENT_ID?: string;
  readonly VITE_GOOGLE_DESKTOP_CLIENT_SECRET?: string;
  readonly VITE_DROPBOX_APP_KEY?: string;
  readonly VITE_DROPBOX_TEST_API_URL?: string;
}
