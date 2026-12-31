import { describe, expect, it, vi } from 'vitest';

import { QrScanError, type QrPicture } from '../qr-scanner';
import { androidQrScanner, type BarcodeScannerPlugin } from './android-qr-scanner';

const PAIRING_QR = 'mosaic-pair:1:3f2b8c1e-5d47-4a90-b6e1-0c9d8a7f6e5b:secret_0123456789-abcdef';

/** The barcode scanner plugin, allowed or not, that reads `content` once its scan is let go. */
function plugin(permission: { held: string; asked?: string } = { held: 'granted' }) {
  let settle: { resolve: (scanned: { content: string }) => void; reject: (error: unknown) => void } | null = null;
  const fake = {
    checkPermissions: vi.fn<BarcodeScannerPlugin['checkPermissions']>(() => Promise.resolve(permission.held)),
    requestPermissions: vi.fn<BarcodeScannerPlugin['requestPermissions']>(() =>
      Promise.resolve(permission.asked ?? 'denied'),
    ),
    scan: vi.fn<BarcodeScannerPlugin['scan']>(
      () =>
        new Promise<{ content: string }>((resolve, reject) => {
          settle = { resolve, reject };
        }),
    ),
    // As the plugin does: the scan it stops is rejected.
    cancel: vi.fn<BarcodeScannerPlugin['cancel']>(() => {
      settle?.reject('cancelled');
      return Promise.resolve();
    }),
  };
  return {
    fake,
    sees: (content: string) => settle?.resolve({ content }),
    fails: (error: unknown) => settle?.reject(error),
  };
}

function reading(scanner: BarcodeScannerPlugin, stop = new AbortController()) {
  const pictures: QrPicture[] = [];
  const read = androidQrScanner(scanner).read({
    signal: stop.signal,
    onPicture: (picture) => {
      pictures.push(picture);
    },
  });
  return { read, pictures, stop };
}

async function problemOf(read: Promise<unknown>): Promise<unknown> {
  try {
    await read;
  } catch (error) {
    return error instanceof QrScanError ? error.problem : error;
  }
  return 'read';
}

/** Lets the promises already settled go on. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('androidQrScanner', () => {
  it('given the camera is allowed, when read, then the plugin scans behind the page and its QR code is answered (UC-11 step 3)', async () => {
    // Arrange
    const t = plugin();
    const { read, pictures } = reading(t.fake);
    await settled();

    // Act
    t.sees(PAIRING_QR);
    const text = await read;

    // Assert
    expect(text).toBe(PAIRING_QR);
    expect(pictures).toEqual([{ kind: 'behind' }]);
    expect(t.fake.scan).toHaveBeenCalledOnce();
    expect(t.fake.requestPermissions).not.toHaveBeenCalled();
    expect(t.fake.cancel).not.toHaveBeenCalled();
  });

  it('given the camera was never asked for, when read, then Android asks the User, and scans once allowed', async () => {
    // Arrange
    const t = plugin({ held: 'prompt', asked: 'granted' });
    const { read } = reading(t.fake);
    await settled();

    // Act
    t.sees(PAIRING_QR);
    const text = await read;

    // Assert
    expect(text).toBe(PAIRING_QR);
    expect(t.fake.requestPermissions).toHaveBeenCalledOnce();
  });

  it('given the User refuses the camera, when read, then says it was denied and never scans', async () => {
    // Arrange
    const t = plugin({ held: 'prompt', asked: 'denied' });

    // Act
    const { read, pictures } = reading(t.fake);
    const failed = await problemOf(read);

    // Assert
    expect(failed).toBe('denied');
    expect(pictures).toEqual([]);
    expect(t.fake.scan).not.toHaveBeenCalled();
  });

  it('given the plugin cannot say whether the camera is allowed, when read, then says the camera could not be used', async () => {
    // Arrange
    const t = plugin();
    t.fake.checkPermissions.mockRejectedValueOnce(new Error('barcode-scanner.check_permissions not allowed'));

    // Act
    const failed = await problemOf(reading(t.fake).read);

    // Assert
    expect(failed).toBe('unavailable');
    expect(t.fake.scan).not.toHaveBeenCalled();
  });

  it('given the scanner looking, when stopped, then the scan is cancelled, which closes the camera, and nothing is read', async () => {
    // Arrange
    const t = plugin();
    const { read, stop } = reading(t.fake);
    await settled();

    // Act
    stop.abort();
    const text = await read;

    // Assert
    expect(text).toBeNull();
    expect(t.fake.cancel).toHaveBeenCalledOnce();
  });

  it('given it is stopped while Android asks for the camera, when allowed, then it never scans', async () => {
    // Arrange
    const t = plugin({ held: 'prompt', asked: 'granted' });
    const stop = new AbortController();
    t.fake.requestPermissions.mockImplementationOnce(() => {
      stop.abort();
      return Promise.resolve('granted');
    });

    // Act
    const text = await reading(t.fake, stop).read;

    // Assert
    expect(text).toBeNull();
    expect(t.fake.scan).not.toHaveBeenCalled();
    expect(t.fake.cancel).not.toHaveBeenCalled();
  });

  it('given it is already stopped, when read, then the plugin is never asked', async () => {
    // Arrange
    const t = plugin();
    const stop = new AbortController();
    stop.abort();

    // Act
    const text = await reading(t.fake, stop).read;

    // Assert
    expect(text).toBeNull();
    expect(t.fake.checkPermissions).not.toHaveBeenCalled();
  });

  it('given the scan fails, when read, then says the camera could not be used', async () => {
    // Arrange
    const t = plugin();
    const { read } = reading(t.fake);
    await settled();

    // Act
    t.fails(new Error('Something went wrong configuring the BarcodeScanner'));
    const failed = await problemOf(read);

    // Assert
    expect(failed).toBe('unavailable');
  });

  it('given a scan read after it was stopped, when it answers, then nothing is read and the later stop cancels nothing more', async () => {
    // Arrange
    const t = plugin();
    t.fake.cancel.mockImplementationOnce(() => Promise.reject(new Error('no scan')));
    const { read, stop } = reading(t.fake);
    await settled();

    // Act
    stop.abort();
    t.sees(PAIRING_QR);
    const text = await read;

    // Assert
    expect(text).toBeNull();
    expect(t.fake.cancel).toHaveBeenCalledOnce();
  });
});
