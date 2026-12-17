import type { BillingPageOpener } from '../billing-page';

/** The tab a page opens in: the part of a Window the opener uses. */
export interface BillingTab {
  readonly closed: boolean;
  opener: unknown;
  location: { replace: (url: string) => void };
  close: () => void;
}

/** The app's own window: the part the opener uses. */
export interface BillingBrowser {
  open: (url: string, target: string) => BillingTab | null;
  location: { assign: (url: string) => void };
}

/**
 * The web version's checkout and customer area (UC-72 step 3, UC-74 step 1): a blank tab opened at the User's click,
 * since a browser blocks one opened later, then sent to the provider's page once the server answers, cut from the app
 * (no `opener`). The page returns that tab to the web host's small pages, which say to go back to Mosaic; this tab
 * learns what happened from the server. A browser that blocked the tab anyway sends this tab there instead: the app
 * opens again when the User comes back, and reads the subscription.
 */
export function webBillingPageOpener(browser: BillingBrowser): BillingPageOpener {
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
