// The Tauri shell's plugins, gathered for createTauriPlatform. main.tsx imports this module only inside the
// shell, so the web version's bundle loads none of it.
import { invoke } from '@tauri-apps/api/core';
import { appDataDir, documentDir, homeDir } from '@tauri-apps/api/path';
import {
  cancel as cancelScan,
  checkPermissions,
  Format,
  requestPermissions,
  scan,
} from '@tauri-apps/plugin-barcode-scanner';
import { save } from '@tauri-apps/plugin-dialog';
import { exists, lstat, mkdir, open, readDir, readFile, remove, rename, watch, writeFile } from '@tauri-apps/plugin-fs';
import { fetch } from '@tauri-apps/plugin-http';
import {
  cancel,
  isPermissionGranted,
  requestPermission,
  Schedule,
  sendNotification,
} from '@tauri-apps/plugin-notification';
import { check } from '@tauri-apps/plugin-updater';

import type { PreferenceStorage } from '../../stores/theme-store';
import { browserCamera } from '../camera-qr-scanner';
import type { TauriModules } from './tauri-platform';

/** How long the folder remote's watcher gathers changes before it tells of them, in milliseconds. */
const REMOTE_WATCH_DELAY_MS = 1000;

export function loadTauriModules(preferences: PreferenceStorage): TauriModules {
  return {
    invoke: (command, args) => invoke(command, args),
    fs: {
      // A file read in pieces (UC-17): `open` and the handle's `read` and `close`, allowed on the vault folder only.
      openRead: async (path) => {
        const handle = await open(path, { read: true });
        return { read: (buffer) => handle.read(buffer), close: () => handle.close() };
      },
      readFile: (path) => readFile(path),
      writeFile: (path, data) => writeFile(path, data, { createNew: true }),
      mkdir: (path, options) => mkdir(path, options),
      readDir: (path) => readDir(path),
      lstat: (path) => lstat(path),
      remove: (path) => remove(path),
      rename: (from, to) => rename(from, to),
      exists: (path) => exists(path),
    },
    appDataDir,
    documentDir,
    homeDir,
    notification: {
      isPermissionGranted,
      requestPermission,
      sendNotification,
      cancel,
      // Once, and even while the device is idle: Android otherwise holds it until the device wakes. With the exact-alarm
      // permission the manifest declares (UC-45: a session's end rings on time), the plugin makes it an exact alarm,
      // setExactAndAllowWhileIdle: the end of a Pomodoro session and, since the plugin offers no other, an event's
      // reminders (the owner's decision of 2026-12-10).
      scheduleAt: (at) => Schedule.at(at, false, true),
    },
    fetch: (url, init) => fetch(url, init),
    updater: {
      // The plugin checks the manifest's signature against the public key the release build set.
      check: async () => {
        const update = await check();
        return update === null
          ? null
          : { version: update.version, downloadAndInstall: () => update.downloadAndInstall() };
      },
    },
    saveDialog: (options) => save(options),
    // The place the save dialog answered, which it let the page write (the fs plugin's scope): replaced, as the User chose.
    writeChosenFile: (path, data) => writeFile(path, data),
    // The folder the vault syncs through (UC-56), watched with what is in it; the changes of a second go as one.
    watch: (path, onChange) => watch(path, onChange, { recursive: true, delayMs: REMOTE_WATCH_DELAY_MS }),
    // Android's scanner (UC-11 step 3; the plugin exists on mobile only). It looks for a QR code alone, and `windowed`
    // draws the camera behind the page instead of over it: the page lets it through and keeps its way to stop.
    barcodeScanner: {
      checkPermissions,
      requestPermissions,
      scan: () => scan({ windowed: true, formats: [Format.QRCode] }),
      cancel: cancelScan,
    },
    // The Windows and Linux apps read the QR code with the web view's own camera, as the web version does.
    camera: browserCamera(),
    preferences,
  };
}
