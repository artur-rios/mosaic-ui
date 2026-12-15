import { describe, expect, it, vi } from 'vitest';

import { PortalNotOpenedError } from '../checkout';
import { tauriBuyerSupport, tauriPortalOpener } from './tauri-portal';

const URL = 'https://customer-portal.paddle.com/cpl_01j7zbyqs3vah3aafp4jf62qaw?action=overview&token=pga_x';

describe('tauriPortalOpener', () => {
  it("given a portal link, when shown, then the shell's open_portal opens it in the system's browser", async () => {
    // Arrange
    const invoke = vi.fn(() => Promise.resolve(null));

    // Act
    await tauriPortalOpener(invoke)().show(URL);

    // Assert
    expect(invoke).toHaveBeenCalledWith('open_portal', { url: URL });
  });

  it('given the shell refuses the link, when shown, then the portal is not opened, by code', async () => {
    // Arrange
    const invoke = vi.fn(() => Promise.reject(new Error('invalid-url')));

    // Act
    const showing = tauriPortalOpener(invoke)().show(URL);

    // Assert
    await expect(showing).rejects.toBeInstanceOf(PortalNotOpenedError);
  });

  it('given nothing was opened, when cancelled, then the shell is not asked', () => {
    // Arrange
    const invoke = vi.fn(() => Promise.resolve(null));

    // Act
    tauriPortalOpener(invoke)().cancel();

    // Assert
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('tauriBuyerSupport', () => {
  it("given a refund to ask for, when Paddle's site is opened, then the shell's open_buyer_support opens paddle.net", async () => {
    // Arrange
    const invoke = vi.fn(() => Promise.resolve(null));

    // Act
    const opened = await tauriBuyerSupport(invoke)();

    // Assert
    expect(opened).toBe(true);
    expect(invoke).toHaveBeenCalledWith('open_buyer_support', { url: 'https://paddle.net' });
  });

  it('given the shell cannot open it, when opened, then it says so', async () => {
    // Arrange
    const invoke = vi.fn(() => Promise.reject(new Error('failed')));

    // Act and assert
    expect(await tauriBuyerSupport(invoke)()).toBe(false);
  });
});
