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
});
