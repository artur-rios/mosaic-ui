import { MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { downloadFile, downloadVaultFile } from './download-file';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('downloadVaultFile (UC-23 AF-03, the web version)', () => {
  it('given a file of the vault, when opened, then the browser downloads its bytes under its name, and the address is let go', async () => {
    // Arrange
    vi.useFakeTimers();
    const vault = new MemoryVaultStore();
    await vault.write('attachments/data.zip', new Uint8Array([1, 2, 3]));
    const made: Blob[] = [];
    const revoked: string[] = [];
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: (blob: Blob) => {
        made.push(blob);
        return 'blob:mosaic/1';
      },
      revokeObjectURL: (url: string) => revoked.push(url),
    });
    const clicked: { href: string; download: string; attached: boolean }[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.getAttribute('href') ?? '', download: this.download, attached: this.isConnected });
    });

    // Act
    await downloadVaultFile(vault, 'attachments/data.zip');
    vi.runAllTimers();

    // Assert
    expect(clicked).toEqual([{ href: 'blob:mosaic/1', download: 'data.zip', attached: true }]);
    expect(new Uint8Array(await (made[0] ?? new Blob()).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(made[0]?.type).toBe('application/octet-stream');
    expect(revoked).toEqual(['blob:mosaic/1']);
    expect(document.querySelector('a[download]')).toBeNull();
    click.mockRestore();
  });

  it('given a file that is not in the vault, when opened, then it fails and nothing is downloaded', async () => {
    // Arrange
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    // Act
    const act = downloadVaultFile(new MemoryVaultStore(), 'gone.zip');

    // Assert
    await expect(act).rejects.toThrow();
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });
});

describe('downloadFile (UC-27 step 2, the web version)', () => {
  it('given an image the app made, when saved, then the browser downloads its bytes under its name and it says so', async () => {
    // Arrange
    vi.useFakeTimers();
    const made: Blob[] = [];
    const revoked: string[] = [];
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: (blob: Blob) => {
        made.push(blob);
        return 'blob:mosaic/2';
      },
      revokeObjectURL: (url: string) => revoked.push(url),
    });
    const clicked: { href: string; download: string }[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.getAttribute('href') ?? '', download: this.download });
    });

    // Act
    const saved = await downloadFile({
      name: 'Plan.svg',
      bytes: new Uint8Array([60, 115]),
      mediaType: 'image/svg+xml',
    });
    vi.runAllTimers();

    // Assert
    expect(saved).toBe(true);
    expect(clicked).toEqual([{ href: 'blob:mosaic/2', download: 'Plan.svg' }]);
    expect(new Uint8Array(await (made[0] ?? new Blob()).arrayBuffer())).toEqual(new Uint8Array([60, 115]));
    // Never shown in the app's own origin: saved as bytes of no particular type.
    expect(made[0]?.type).toBe('application/octet-stream');
    expect(revoked).toEqual(['blob:mosaic/2']);
    click.mockRestore();
  });
});
