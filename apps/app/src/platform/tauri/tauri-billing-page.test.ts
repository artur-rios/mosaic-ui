import { describe, expect, it, vi } from 'vitest';

import { CheckoutNotOpenedError, PortalNotOpenedError } from '../billing-page';
import { tauriBillingPageOpener } from './tauri-billing-page';

const CHECKOUT = 'https://moneta.example.com/checkout/chk_7Qm2kVxN';
const SESSION = 'https://moneta.example.com/customer/session/sl_4d1e9b7a';

describe('tauriBillingPageOpener', () => {
  it.each([
    ['checkout', CHECKOUT],
    ['customer-area', SESSION],
  ] as const)(
    "given the %s's address, when shown, then the shell's open_billing_page opens it in the system's browser",
    async (kind, url) => {
      // Arrange
      const invoke = vi.fn(() => Promise.resolve(null));

      // Act
      await tauriBillingPageOpener(invoke)(kind).show(url);

      // Assert
      expect(invoke).toHaveBeenCalledWith('open_billing_page', { url });
    },
  );

  it.each([
    ['checkout', CheckoutNotOpenedError],
    ['customer-area', PortalNotOpenedError],
  ] as const)(
    'given the shell refuses the address, when the %s is shown, then it says it was not opened',
    async (kind, error) => {
      // Arrange
      const invoke = vi.fn(() => Promise.reject(new Error('invalid-url')));

      // Act
      const showing = tauriBillingPageOpener(invoke)(kind).show(CHECKOUT);

      // Assert
      await expect(showing).rejects.toBeInstanceOf(error);
    },
  );

  it('given nothing was opened, when cancelled, then the shell is not asked', () => {
    // Arrange
    const invoke = vi.fn(() => Promise.resolve(null));

    // Act
    tauriBillingPageOpener(invoke)('customer-area').cancel();

    // Assert
    expect(invoke).not.toHaveBeenCalled();
  });
});
