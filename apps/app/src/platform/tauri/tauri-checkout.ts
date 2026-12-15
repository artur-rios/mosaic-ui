import { CheckoutNotOpenedError, type CheckoutOpener } from '../checkout';
import type { Invoke } from './invoke';

/**
 * The installed apps' checkout (UC-72 step 3): the system's browser, opened by the shell's `open_checkout`, which
 * opens only an https address of a Paddle transaction (src-tauri/crates/mosaic-open) and nothing else.
 */
export function tauriCheckoutOpener(invoke: Invoke): CheckoutOpener {
  return () => ({
    async show(url) {
      try {
        await invoke('open_checkout', { url });
      } catch {
        throw new CheckoutNotOpenedError();
      }
    },
    cancel() {
      // Nothing was opened before the address came.
    },
  });
}
