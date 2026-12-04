import { describe, expect, it } from 'vitest';

import { describeDevice } from './device';

const FIREFOX_ON_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0';
const CHROME_ON_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36';
const EDGE_ON_WINDOWS = `${CHROME_ON_WINDOWS} Edg/141.0`;
const SAFARI_ON_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15';
const CHROME_ON_ANDROID =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP4A.250105.002; wv) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36';
const WEBKIT_ON_LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)';

describe('describeDevice', () => {
  it.each([
    ['Firefox on Linux', FIREFOX_ON_LINUX, 'Firefox on Linux'],
    ['Chrome on Windows', CHROME_ON_WINDOWS, 'Chrome on Windows'],
    ['Edge on Windows', EDGE_ON_WINDOWS, 'Edge on Windows'],
    ['Safari on macOS', SAFARI_ON_MAC, 'Safari on macOS'],
    ['Chrome on Android', CHROME_ON_ANDROID, 'Chrome on Android'],
    ['an unknown browser', 'SomethingElse/1.0', 'Web browser'],
  ])(
    'given %s, when the web version describes its device, then names the browser and the system',
    (_case, userAgent, name) => {
      // Act
      const device = describeDevice('web', userAgent);

      // Assert
      expect(device).toEqual({ platform: 'Web', name });
    },
  );

  it('given the installed app on Windows, when described, then is a Windows device', () => {
    // Act
    const device = describeDevice('desktop', CHROME_ON_WINDOWS);

    // Assert
    expect(device).toEqual({ platform: 'Windows', name: 'Windows' });
  });

  it('given the installed app on Linux, when described, then is a Linux device', () => {
    // Act
    const device = describeDevice('desktop', WEBKIT_ON_LINUX);

    // Assert
    expect(device).toEqual({ platform: 'Linux', name: 'Linux' });
  });

  it("given the installed app on Android, when described, then is named after the phone's model", () => {
    // Act
    const device = describeDevice('android', CHROME_ON_ANDROID);

    // Assert
    expect(device).toEqual({ platform: 'Android', name: 'Pixel 9 (Android)' });
  });

  it('given the installed app on Android without a model, when described, then is named Android', () => {
    // Act
    const device = describeDevice('android', 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36');

    // Assert
    expect(device).toEqual({ platform: 'Android', name: 'Android' });
  });

  it('given a model name longer than a device name may be, when described, then is cut to fit', () => {
    // Act
    const device = describeDevice('android', `Mozilla/5.0 (Linux; Android 15; ${'M'.repeat(120)}) AppleWebKit/537.36`);

    // Assert
    expect(device.name).toHaveLength(100);
  });
});
