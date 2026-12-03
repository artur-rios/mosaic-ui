/**
 * Where the app runs: the Tauri shell on Windows or Linux, the Tauri shell on Android, or a browser (the web
 * version, installed as a progressive web app or not). Each has its own implementations of the core's storage,
 * secure storage and notifications (IR-12).
 */
export type PlatformKind = 'desktop' | 'android' | 'web';

export interface PlatformEnvironment {
  /** Whether the Tauri shell hosts the page (`isTauri()` of @tauri-apps/api). */
  isTauri: boolean;
  userAgent: string;
}

export function detectPlatform({ isTauri, userAgent }: PlatformEnvironment): PlatformKind {
  if (!isTauri) {
    return 'web';
  }
  // Android's system web view says so in its user agent; Tauri builds only Android, Linux and Windows.
  return /\bAndroid\b/u.test(userAgent) ? 'android' : 'desktop';
}
