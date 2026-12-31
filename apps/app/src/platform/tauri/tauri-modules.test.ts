import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve('invoked')) }));
vi.mock('@tauri-apps/api/path', () => ({
  appDataDir: vi.fn(() => Promise.resolve('/data')),
  documentDir: vi.fn(() => Promise.resolve('/home/ada/Documents')),
  homeDir: vi.fn(() => Promise.resolve('/home/ada')),
}));
vi.mock('@tauri-apps/plugin-fs', () => ({
  open: vi.fn(() =>
    Promise.resolve({ read: vi.fn(() => Promise.resolve(null)), close: vi.fn(() => Promise.resolve()) }),
  ),
  readFile: vi.fn(),
  writeFile: vi.fn(() => Promise.resolve()),
  mkdir: vi.fn(),
  readDir: vi.fn(),
  lstat: vi.fn(),
  remove: vi.fn(),
  rename: vi.fn(),
  exists: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn(() => Promise.resolve('/home/ada/Plan.png')) }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn() }));
vi.mock('@tauri-apps/plugin-barcode-scanner', () => ({
  Format: { QRCode: 'QR_CODE' },
  scan: vi.fn(() => Promise.resolve({ content: 'mosaic-pair:1:read', format: 'QR_CODE', bounds: null })),
  cancel: vi.fn(() => Promise.resolve()),
  checkPermissions: vi.fn(() => Promise.resolve('prompt')),
  requestPermissions: vi.fn(() => Promise.resolve('granted')),
}));
vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: vi.fn(),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
  cancel: vi.fn(() => Promise.resolve()),
  Schedule: {
    at: vi.fn((date: Date, repeating: boolean, allowWhileIdle: boolean) => ({ date, repeating, allowWhileIdle })),
  },
}));

describe('loadTauriModules', () => {
  it('given the notification plugin, when a reminder is scheduled, then it is once, at its time, even while the device is idle (UC-41)', async () => {
    // Arrange
    const { loadTauriModules } = await import('./tauri-modules');
    const modules = loadTauriModules(localStorage);
    const at = new Date('2030-01-07T08:50:00.000Z');

    // Act
    const schedule = modules.notification.scheduleAt(at);

    // Assert
    expect(schedule).toEqual({ date: at, repeating: false, allowWhileIdle: true });
  });

  it("given the shell's plugins, when loaded, then a file is created new and never replaced in place", async () => {
    // Arrange
    const fs = await import('@tauri-apps/plugin-fs');
    const { loadTauriModules } = await import('./tauri-modules');
    const modules = loadTauriModules(localStorage);

    // Act
    await modules.fs.writeFile('/data/vault/.mosaic-tmp-1', new Uint8Array([1]));

    // Assert
    expect(fs.writeFile).toHaveBeenCalledWith('/data/vault/.mosaic-tmp-1', new Uint8Array([1]), { createNew: true });
    expect(await modules.invoke('secure_get', { name: 'x' })).toBe('invoked');
    expect(await modules.appDataDir()).toBe('/data');
    expect(await modules.documentDir()).toBe('/home/ada/Documents');
    expect(await modules.homeDir()).toBe('/home/ada');
    expect(modules.preferences).toBe(localStorage);
  });

  it('given the updater plugin, when a newer release is found, then offers its version and installs it', async () => {
    // Arrange
    const updater = await import('@tauri-apps/plugin-updater');
    const downloadAndInstall = vi.fn(() => Promise.resolve());
    vi.mocked(updater.check)
      .mockResolvedValueOnce({ version: '2.0.0', downloadAndInstall } as unknown as Awaited<
        ReturnType<typeof updater.check>
      >)
      .mockResolvedValueOnce(null);
    const { loadTauriModules } = await import('./tauri-modules');
    const modules = loadTauriModules(localStorage);

    // Act
    const found = await modules.updater.check();
    await found?.downloadAndInstall();
    const none = await modules.updater.check();

    // Assert
    expect(found?.version).toBe('2.0.0');
    expect(downloadAndInstall).toHaveBeenCalledOnce();
    expect(none).toBeNull();
  });

  it('given the save dialog, when an image is saved, then the place chosen is written, replacing what the User chose to replace (UC-27)', async () => {
    // Arrange
    const fs = await import('@tauri-apps/plugin-fs');
    const dialog = await import('@tauri-apps/plugin-dialog');
    const { loadTauriModules } = await import('./tauri-modules');
    const modules = loadTauriModules(localStorage);
    const options = {
      title: 'Save the image',
      defaultPath: 'Plan.png',
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    };

    // Act
    const chosen = await modules.saveDialog(options);
    await modules.writeChosenFile('/home/ada/Plan.png', new Uint8Array([2]));

    // Assert
    expect(chosen).toBe('/home/ada/Plan.png');
    expect(dialog.save).toHaveBeenCalledWith(options);
    expect(fs.writeFile).toHaveBeenLastCalledWith('/home/ada/Plan.png', new Uint8Array([2]));
  });

  it('given a vault file, when read in pieces, then it is opened to read only and closed (UC-17)', async () => {
    // Arrange
    const fs = await import('@tauri-apps/plugin-fs');
    const { loadTauriModules } = await import('./tauri-modules');
    const modules = loadTauriModules(localStorage);

    // Act
    const reader = await modules.fs.openRead('/data/vault/a.md');
    const read = await reader.read(new Uint8Array(4));
    await reader.close();

    // Assert
    expect(fs.open).toHaveBeenCalledWith('/data/vault/a.md', { read: true });
    expect(read).toBeNull();
  });

  it('given the barcode scanner plugin, when it scans, then it looks for a QR code alone, the camera behind the page, which keeps the way to stop it (UC-11 step 3)', async () => {
    // Arrange
    const scanner = await import('@tauri-apps/plugin-barcode-scanner');
    const { loadTauriModules } = await import('./tauri-modules');
    const modules = loadTauriModules(localStorage);

    // Act
    const held = await modules.barcodeScanner.checkPermissions();
    const asked = await modules.barcodeScanner.requestPermissions();
    const scanned = await modules.barcodeScanner.scan();
    await modules.barcodeScanner.cancel();

    // Assert
    expect([held, asked]).toEqual(['prompt', 'granted']);
    expect(scanned.content).toBe('mosaic-pair:1:read');
    expect(scanner.scan).toHaveBeenCalledExactlyOnceWith({ windowed: true, formats: ['QR_CODE'] });
    expect(scanner.cancel).toHaveBeenCalledOnce();
  });

  it("given the shell's page, when loaded, then its camera is the web view's own (UC-11 step 3, Windows and Linux)", async () => {
    // Arrange
    const { loadTauriModules } = await import('./tauri-modules');

    // Act
    const modules = loadTauriModules(localStorage);

    // Assert
    expect(modules.camera.createVideo()).toBeInstanceOf(HTMLVideoElement);
  });
});
