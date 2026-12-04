import { describe, expect, it, vi } from 'vitest';

import { listenForDeepLinks, routeForDeepLink, type DeepLinkSource } from './deep-link';

describe('routeForDeepLink', () => {
  it.each([
    ['mosaic://reset-password?token=abc', '/reset-password?token=abc'],
    ['mosaic://reset-password/?token=abc', '/reset-password?token=abc'],
    ['mosaic://invitation?code=X1Y2', '/invitation?code=X1Y2'],
    ['https://mosaic.example.com/reset-password?token=abc', '/reset-password?token=abc'],
    ['https://mosaic.example.com/invitation?code=X1Y2', '/invitation?code=X1Y2'],
  ])('given %s, when routed, then opens %s', (url, route) => {
    // Act
    const answer = routeForDeepLink(url);

    // Assert
    expect(answer).toBe(route);
  });

  it.each([
    'mosaic://settings',
    'mosaic://reset-password/extra?token=abc',
    'https://mosaic.example.com/admin',
    'http://mosaic.example.com/invitation?code=1',
    'javascript:alert(1)',
    'not a link',
  ])('given %s, when routed, then opens nothing', (url) => {
    // Act
    const answer = routeForDeepLink(url);

    // Assert
    expect(answer).toBeNull();
  });
});

describe('listenForDeepLinks', () => {
  function source(current: string[] | null) {
    let listener: ((urls: string[]) => void) | undefined;
    const links: DeepLinkSource = {
      getCurrent: () => Promise.resolve(current),
      onOpenUrl: (handler) => {
        listener = handler;
        return Promise.resolve(() => undefined);
      },
    };
    return { links, open: (urls: string[]) => listener?.(urls) };
  }

  it('given the app was started by a link, when listening, then opens its route', async () => {
    // Arrange
    const navigate = vi.fn();
    const { links } = source(['mosaic://invitation?code=X1Y2']);

    // Act
    await listenForDeepLinks(links, navigate);

    // Assert
    expect(navigate).toHaveBeenCalledWith('/invitation?code=X1Y2');
  });

  it('given a running app, when links arrive, then opens the first one it knows', async () => {
    // Arrange
    const navigate = vi.fn();
    const { links, open } = source(null);
    await listenForDeepLinks(links, navigate);

    // Act
    open(['mosaic://unknown', 'mosaic://reset-password?token=t']);
    open(['mosaic://unknown']);

    // Assert
    expect(navigate.mock.calls).toEqual([['/reset-password?token=t']]);
  });
});
