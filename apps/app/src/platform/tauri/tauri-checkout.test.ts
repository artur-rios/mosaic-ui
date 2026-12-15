import { describe, expect, it, vi } from 'vitest';

import { CheckoutNotOpenedError } from '../checkout';
import { tauriCheckoutOpener } from './tauri-checkout';

const URL = 'https://mosaic.example.com/checkout?_ptxn=txn_01hv8wptq8987qeep44cyrewp9';

describe('tauriCheckoutOpener', () => {
  it("given a checkout address, when shown, then the shell's open_checkout opens it in the system's browser", async () => {
    // Arrange
    const invoke = vi.fn(() => Promise.resolve(null));

    // Act
    await tauriCheckoutOpener(invoke)().show(URL);

    // Assert
    expect(invoke).toHaveBeenCalledWith('open_checkout', { url: URL });
  });

  it('given the shell refuses the address, when shown, then the checkout is not opened, by code', async () => {
    // Arrange
    const invoke = vi.fn(() => Promise.reject(new Error('invalid-url')));

    // Act
    const showing = tauriCheckoutOpener(invoke)().show(URL);

    // Assert
    await expect(showing).rejects.toBeInstanceOf(CheckoutNotOpenedError);
  });
});
