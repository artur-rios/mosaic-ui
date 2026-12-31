// @vitest-environment node
import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

// UC-45 on Android (the owner's decision of 2026-12-10): a Pomodoro session's end rings on time, as an exact alarm that
// fires while the device dozes. The notification plugin schedules one whenever the app may: Android 13 and later grant
// USE_EXACT_ALARM at install to a timer app; Android 12 needs SCHEDULE_EXACT_ALARM, which it grants by default, and only
// up to it, as later versions take USE_EXACT_ALARM.

const MANIFEST = new URL('../../../src-tauri/gen/android/app/src/main/AndroidManifest.xml', import.meta.url);

describe('the Android manifest', () => {
  it('given the app, when its manifest is read, then it asks for exact alarms: USE_EXACT_ALARM, and SCHEDULE_EXACT_ALARM up to Android 12L', async () => {
    // Act
    const manifest = await readFile(MANIFEST, 'utf8');

    // Assert
    expect(manifest).toMatch(/<uses-permission android:name="android\.permission\.USE_EXACT_ALARM" \/>/u);
    expect(manifest).toMatch(
      /<uses-permission\s+android:name="android\.permission\.SCHEDULE_EXACT_ALARM"\s+android:maxSdkVersion="32" \/>/u,
    );
  });

  // UC-11 step 3 on Android: the barcode scanner plugin's own manifest, merged into the app's, asks for the camera
  // permission and says the app uses a camera, which Android reads as "needs one" unless told otherwise. AF-05: a device
  // without a camera types the code, so it must still be offered the app; the app's manifest takes the plugin's entry
  // over to say so.
  it("given a device without a camera, when the app's manifest is read, then the camera the scanner uses is not required (AF-05)", async () => {
    // Act
    const manifest = await readFile(MANIFEST, 'utf8');

    // Assert
    expect(manifest).toMatch(/<manifest[^>]*\sxmlns:tools="http:\/\/schemas\.android\.com\/tools"/u);
    expect(manifest).toMatch(
      /<uses-feature\s+android:name="android\.hardware\.camera\.any"\s+android:required="false"\s+tools:node="replace" \/>/u,
    );
    // The CAMERA permission alone makes a shop read a camera, and its autofocus, as required: said not to be, too.
    expect(manifest).toMatch(/<uses-feature android:name="android\.hardware\.camera" android:required="false" \/>/u);
    expect(manifest).toMatch(
      /<uses-feature android:name="android\.hardware\.camera\.autofocus" android:required="false" \/>/u,
    );
  });
});

const CAPABILITIES = new URL('../../../src-tauri/capabilities/', import.meta.url);

interface Capability {
  platforms?: string[];
  windows: string[];
  permissions: (string | { identifier: string })[];
}

async function capability(name: string): Promise<Capability> {
  return JSON.parse(await readFile(new URL(name, CAPABILITIES), 'utf8')) as Capability;
}

function scannerPermissions({ permissions }: Capability): string[] {
  return permissions
    .map((permission) => (typeof permission === 'string' ? permission : permission.identifier))
    .filter((permission) => permission.startsWith('barcode-scanner:'));
}

describe("the shell's capabilities", () => {
  it('given the Android app, when its capability is read, then the page may ask for the camera, scan and stop a scan, and nothing else of the scanner (UC-11 step 3)', async () => {
    // Act
    const android = await capability('android.json');

    // Assert
    expect(android.platforms).toEqual(['android']);
    expect(android.windows).toEqual(['main']);
    expect(android.permissions).toEqual([
      'barcode-scanner:allow-check-permissions',
      'barcode-scanner:allow-request-permissions',
      'barcode-scanner:allow-scan',
      'barcode-scanner:allow-cancel',
    ]);
  });

  it('given Windows and Linux, which have no scanner plugin, when their capabilities are read, then none names it', async () => {
    // Act
    const everywhere = await capability('default.json');
    const desktop = await capability('desktop.json');

    // Assert
    expect(scannerPermissions(everywhere)).toEqual([]);
    expect(scannerPermissions(desktop)).toEqual([]);
  });
});
