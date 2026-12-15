import type { CheckoutOpener } from '../checkout';

/** The tab a checkout opens in: the part of a Window the opener uses. */
export interface CheckoutTab {
  readonly closed: boolean;
  opener: unknown;
  location: { replace: (url: string) => void };
  close: () => void;
}

/** The app's own window: the part the opener uses. */
export interface CheckoutBrowser {
  open: (url: string, target: string) => CheckoutTab | null;
  location: { assign: (url: string) => void };
}

/**
 * The web version's checkout (UC-72 step 3): a blank tab opened at the User's click, since a browser blocks one opened
 * later, then sent to Paddle's checkout once the server answers, cut from the app (no `opener`). A browser that blocked
 * the tab anyway sends this tab to the checkout instead: the app opens again on return and reads the subscription.
 */
export function webCheckoutOpener(browser: CheckoutBrowser): CheckoutOpener {
  return () => {
    const tab = browser.open('about:blank', '_blank');
    return {
      show(url) {
        if (tab === null || tab.closed) {
          browser.location.assign(url);
        } else {
          tab.opener = null;
          tab.location.replace(url);
        }
        return Promise.resolve();
      },
      cancel() {
        tab?.close();
      },
    };
  };
}
