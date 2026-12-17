// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { publicPageAt, publicPages, renderPublicPages } from './public-pages';

// The plugin that writes the web host's public pages (FR-BL-13, IR-14) and serves them while developing.

type Hook = (...args: unknown[]) => unknown;

type Middleware = (request: unknown, response: unknown, next: (error?: unknown) => void) => void;

/** The middleware the plugin adds to a dev server whose modules answer `render`. */
function middleware(render: (slug: string) => string): Middleware {
  let added: Middleware | undefined;
  const server = {
    middlewares: {
      use: (handler: Middleware) => {
        added = handler;
      },
    },
    ssrLoadModule: () => Promise.resolve({ renderPublicPage: render }),
  };
  (publicPages().configureServer as Hook)(server);
  if (added === undefined) {
    throw new Error('No middleware was added.');
  }
  return added;
}

/** Asks the middleware for `url`: what it answered, or that it passed the request on. */
function ask(handler: Middleware, url: string) {
  return new Promise<{ passed: boolean; type?: string; body?: string; error?: unknown }>((resolve) => {
    const headers: Record<string, string> = {};
    handler(
      { url },
      {
        setHeader: (name: string, value: string) => (headers[name] = value),
        end: (body: string) => {
          resolve({ passed: false, type: headers['Content-Type'], body });
        },
      },
      (error?: unknown) => {
        resolve({ passed: true, error });
      },
    );
  });
}

describe('publicPageAt', () => {
  it.each([
    ['/features', 'features'],
    ['/prices/', 'prices'],
    ['/refund-policy?from=app', 'refund-policy'],
    ['/privacy', 'privacy'],
    ['/terms', 'terms'],
    ['/subscribed', 'subscribed'],
    ['/checkout-closed/', 'checkout-closed'],
    ['/billing-done', 'billing-done'],
    ['/checkout', null],
    ['/account', null],
    ['/prices/more', null],
    ['/pages/prices.html', null],
  ])('given %s, when matched, then it is the page %s', (url, page) => {
    // Act
    const slug = publicPageAt(url);

    // Assert
    expect(slug).toBe(page);
  });
});

describe('renderPublicPages', () => {
  it('given the pages, when rendered for the build, then each is a file of its own beside their stylesheet', async () => {
    // Act
    const files = await renderPublicPages();

    // Assert
    expect(files.map((file) => file.fileName)).toEqual([
      'pages/features.html',
      'pages/prices.html',
      'pages/terms.html',
      'pages/refund-policy.html',
      'pages/privacy.html',
      'pages/subscribed.html',
      'pages/checkout-closed.html',
      'pages/billing-done.html',
      'pages/pages.css',
    ]);
    expect(files[1]?.source).toContain('<h1>Prices</h1>');
    expect(files[8]?.source).toContain('max-width');
  });
});

describe('publicPages', () => {
  it('given a build, when its bundle is generated, then every page and the stylesheet are emitted', async () => {
    // Arrange
    const emitted: string[] = [];
    const context = {
      emitFile: ({ fileName }: { fileName: string }) => {
        emitted.push(fileName);
        return fileName;
      },
    };

    // Act
    await (publicPages().generateBundle as Hook).call(context);

    // Assert
    expect(emitted).toHaveLength(9);
    expect(emitted).toContain('pages/refund-policy.html');
  });

  it('given the dev server, when a page is asked for, then it is rendered as HTML', async () => {
    // Arrange
    const handler = middleware((slug) => `<h1>${slug}</h1>`);

    // Act
    const answer = await ask(handler, '/refund-policy');

    // Assert
    expect(answer).toEqual({ passed: false, type: 'text/html; charset=utf-8', body: '<h1>refund-policy</h1>' });
  });

  it('given the dev server, when the stylesheet is asked for, then it is served', async () => {
    // Arrange
    const handler = middleware(() => '');

    // Act
    const answer = await ask(handler, '/pages/pages.css');

    // Assert
    expect(answer.type).toBe('text/css');
    expect(answer.body).toContain('max-width');
  });

  it("given the dev server, when one of the app's routes is asked for, then it is passed on", async () => {
    // Arrange
    const handler = middleware(() => '');

    // Act
    const answer = await ask(handler, '/account');

    // Assert
    expect(answer).toEqual({ passed: true, error: undefined });
  });

  it('given the dev server, when rendering fails, then the failure is passed on', async () => {
    // Arrange
    const failure = new Error('broken');
    const handler = middleware(() => {
      throw failure;
    });

    // Act
    const answer = await ask(handler, '/terms');

    // Assert
    expect(answer).toEqual({ passed: true, error: failure });
  });
});
