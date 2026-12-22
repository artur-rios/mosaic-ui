import type { DevicePlatform } from '@mosaic/core';

import type { PlatformKind } from './detect';

/** The longest name a device may have (System Requirements Document §4.5). */
export const MAXIMUM_DEVICE_NAME_LENGTH = 100;

export interface DeviceIdentity {
  platform: DevicePlatform;
  /** The name it starts with in the device list: its platform and, where the system says, its model or browser. */
  name: string;
}

const BROWSERS: [RegExp, string][] = [
  [/\bEdg\//u, 'Edge'],
  [/\bFirefox\//u, 'Firefox'],
  [/\bChrome\//u, 'Chrome'],
  [/\bVersion\/[\d.]+ .*Safari\//u, 'Safari'],
];

const SYSTEMS: [RegExp, string][] = [
  [/\bAndroid\b/u, 'Android'],
  [/\bWindows\b/u, 'Windows'],
  [/\bMac OS X\b/u, 'macOS'],
  [/\bLinux\b/u, 'Linux'],
];

function first(userAgent: string, patterns: [RegExp, string][]): string | null {
  return patterns.find(([pattern]) => pattern.test(userAgent))?.[1] ?? null;
}

/** The phone's model from Android's user agent (`Android 15; Pixel 9 Build/…`), or null when it does not say. */
function androidModel(userAgent: string): string | null {
  const model = /\bAndroid [\d.]+; ([^;)]+)/u
    .exec(userAgent)?.[1]
    ?.replace(/ Build\/.*$/u, '')
    .trim();
  return model === undefined || model === '' ? null : model;
}

/**
 * What this device is, for the server's device list (FR-AC-09): its platform, and a name the user recognizes.
 * The user agent is only a hint, so a name it cannot make is plainly the platform's.
 */
export function describeDevice(kind: PlatformKind, userAgent: string): DeviceIdentity {
  let identity: DeviceIdentity;
  if (kind === 'android') {
    const model = androidModel(userAgent);
    identity = { platform: 'Android', name: model === null ? 'Android' : `${model} (Android)` };
  } else if (kind === 'desktop') {
    const platform = /\bWindows\b/u.test(userAgent) ? 'Windows' : 'Linux';
    identity = { platform, name: platform };
  } else {
    const browser = first(userAgent, BROWSERS);
    const system = first(userAgent, SYSTEMS);
    identity = {
      platform: 'Web',
      name: browser === null ? 'Web browser' : system === null ? browser : `${browser} on ${system}`,
    };
  }
  return { ...identity, name: identity.name.slice(0, MAXIMUM_DEVICE_NAME_LENGTH) };
}
