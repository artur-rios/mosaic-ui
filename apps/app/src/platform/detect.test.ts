import { describe, expect, it } from 'vitest';

import { detectPlatform } from './detect';

const CHROME_ON_ANDROID =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36';
const WEBKIT_ON_LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)';

describe('detectPlatform', () => {
  it('given no Tauri shell, when detected, then answers web, even on Android', () => {
    // Act
    const platform = detectPlatform({ isTauri: false, userAgent: CHROME_ON_ANDROID });

    // Assert
    expect(platform).toBe('web');
  });

  it("given the Tauri shell in Android's web view, when detected, then answers android", () => {
    // Act
    const platform = detectPlatform({ isTauri: true, userAgent: CHROME_ON_ANDROID });

    // Assert
    expect(platform).toBe('android');
  });

  it('given the Tauri shell on Linux or Windows, when detected, then answers desktop', () => {
    // Act
    const platform = detectPlatform({ isTauri: true, userAgent: WEBKIT_ON_LINUX });

    // Assert
    expect(platform).toBe('desktop');
  });
});
