import { PADDLE_BUYER_SUPPORT_URL } from '@mosaic/core';

import { PortalNotOpenedError, type CheckoutOpener } from '../checkout';
import type { Invoke } from './invoke';

/**
 * The installed apps' customer portal (UC-74 step 1): the system's browser, opened by the shell's `open_portal`, which
 * opens only an https link on Paddle's portal hosts (src-tauri/crates/mosaic-open) and nothing else.
 */
export function tauriPortalOpener(invoke: Invoke): CheckoutOpener {
  return () => ({
    async show(url) {
      try {
        await invoke('open_portal', { url });
      } catch {
        throw new PortalNotOpenedError();
      }
    },
    cancel() {
      // Nothing was opened before the link came.
    },
  });
}

/**
 * Opens Paddle's buyer support site, where a refund is asked of Paddle (UC-74 AF-02), in the system's browser: the
 * shell's `open_buyer_support` opens https://paddle.net alone. Answers whether it opened.
 */
export function tauriBuyerSupport(invoke: Invoke): () => Promise<boolean> {
  return async () => {
    try {
      await invoke('open_buyer_support', { url: PADDLE_BUYER_SUPPORT_URL });
      return true;
    } catch {
      return false;
    }
  };
}
