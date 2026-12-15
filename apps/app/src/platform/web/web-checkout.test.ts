import { describe, expect, it, vi } from 'vitest';

import { webCheckoutOpener, type CheckoutBrowser, type CheckoutTab } from './web-checkout';

const URL = 'https://mosaic.example.com/checkout?_ptxn=txn_01hv8wptq8987qeep44cyrewp9';

function tab(): CheckoutTab & { replaced: string[] } {
  const replaced: string[] = [];
  return {
    closed: false,
    opener: {},
    replaced,
    location: {
      replace: (url: string) => {
        replaced.push(url);
      },
    },
    close: vi.fn(),
  };
}

function browser(opened: CheckoutTab | null): CheckoutBrowser & { assigned: string[]; opened: string[] } {
  const assigned: string[] = [];
  const openedUrls: string[] = [];
  return {
    assigned,
    opened: openedUrls,
    open: (url: string) => {
      openedUrls.push(url);
      return opened;
    },
    location: {
      assign: (url: string) => {
        assigned.push(url);
      },
    },
  };
}

describe('webCheckoutOpener', () => {
  it('given a click, when the checkout is shown, then a blank tab opened at the click goes to it, cut from the app', async () => {
    // Arrange
    const opened = tab();
    const page = browser(opened);

    // Act
    const prepared = webCheckoutOpener(page)();
    await prepared.show(URL);

    // Assert
    expect(page.opened).toEqual(['about:blank']);
    expect(opened.opener).toBeNull();
    expect(opened.replaced).toEqual([URL]);
    expect(page.assigned).toEqual([]);
  });

  it('given the browser blocked the tab, when the checkout is shown, then this tab goes to it rather than fail silently', async () => {
    // Arrange
    const page = browser(null);

    // Act
    await webCheckoutOpener(page)().show(URL);

    // Assert
    expect(page.assigned).toEqual([URL]);
  });

  it('given the tab was closed meanwhile, when the checkout is shown, then this tab goes to it', async () => {
    // Arrange
    const opened = { ...tab(), closed: true };
    const page = browser(opened);

    // Act
    await webCheckoutOpener(page)().show(URL);

    // Assert
    expect(page.assigned).toEqual([URL]);
  });

  it('given no checkout could be started, when cancelled, then the blank tab is closed', () => {
    // Arrange
    const opened = tab();

    // Act
    webCheckoutOpener(browser(opened))().cancel();

    // Assert
    expect(opened.close).toHaveBeenCalledOnce();
  });
});
