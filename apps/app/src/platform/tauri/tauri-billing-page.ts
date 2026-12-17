import { notOpened, type BillingPageOpener } from '../billing-page';
import type { Invoke } from './invoke';

/**
 * The installed apps' checkout and customer area (UC-72 step 3, UC-74 step 1): the system's browser, opened by the
 * shell's `open_billing_page`, which opens only an `https` address on a host name (src-tauri/crates/mosaic-open) and
 * nothing else. The link is never logged.
 */
export function tauriBillingPageOpener(invoke: Invoke): BillingPageOpener {
  return (kind) => ({
    async show(url) {
      try {
        await invoke('open_billing_page', { url });
      } catch {
        throw notOpened(kind);
      }
    },
    cancel() {
      // Nothing was opened before the address came.
    },
  });
}
