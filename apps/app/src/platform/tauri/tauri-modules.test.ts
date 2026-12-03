import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve('invoked')) }));
vi.mock('@tauri-apps/api/path', () => ({ appDataDir: vi.fn(() => Promise.resolve('/data')) }));
vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: vi.fn(),
  writeFile: vi.fn(() => Promise.resolve()),
  mkdir: vi.fn(),
  readDir: vi.fn(),
  lstat: vi.fn(),
  remove: vi.fn(),
  rename: vi.fn(),
  exists: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: vi.fn(),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
}));

describe('loadTauriModules', () => {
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
    expect(modules.preferences).toBe(localStorage);
  });
});
