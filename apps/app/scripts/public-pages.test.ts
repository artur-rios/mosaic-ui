// @vitest-environment node
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { bifrostFonts } from './bifrost-files';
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
  return new Promise<{ passed: boolean; type?: string; body?: string | Uint8Array; error?: unknown }>((resolve) => {
    const headers: Record<string, string> = {};
    handler(
      { url },
      {
        setHeader: (name: string, value: string) => (headers[name] = value),
        end: (body: string | Uint8Array) => {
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
  it('given the pages, when rendered for the build, then each is a file of its own beside their stylesheet and its fonts', async () => {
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
      'pages/fonts/Geist-Bold.woff2',
      'pages/fonts/Geist-ExtraBold.woff2',
      'pages/fonts/Geist-Medium.woff2',
      'pages/fonts/Geist-Regular.woff2',
      'pages/fonts/Geist-SemiBold.woff2',
      'pages/fonts/JetBrainsMono-Medium.woff2',
      'pages/fonts/JetBrainsMono-Regular.woff2',
    ]);
    expect(files[1]?.source).toContain('<h1>Prices</h1>');
    expect(files[8]?.source).toContain('max-width');
  });

  it("given the stylesheet, when emitted, then Bifrost's tokens and fonts come before the pages' own rules", async () => {
    // Act
    const files = await renderPublicPages();

    // Assert
    const css = String(files.find(({ fileName }) => fileName === 'pages/pages.css')?.source);
    const places = ['@font-face', '--bf-background', '--bf-accent:#0a6a68', 'max-width'].map((part) =>
      css.indexOf(part),
    );
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  it('given the stylesheet, when emitted, then each font it loads is emitted where it asks for it', async () => {
    // Act
    const files = await renderPublicPages();

    // Assert
    const css = String(files.find(({ fileName }) => fileName === 'pages/pages.css')?.source);
    const asked = [...css.matchAll(/url\("\.\/(fonts\/[^"]+)"\)/gu)].map(([, name]) => `pages/${name ?? ''}`);
    const fonts = files.filter(({ fileName }) => fileName.endsWith('.woff2'));
    expect(asked).toHaveLength(7);
    expect(asked.sort()).toEqual(fonts.map(({ fileName }) => fileName));
    // A WOFF2 file starts with `wOF2`: the bytes are the font's, not a text of them.
    expect(fonts.map(({ source }) => Buffer.from(source).toString('latin1', 0, 4))).toEqual(fonts.map(() => 'wOF2'));
  });
});

describe('publicPages', () => {
  it('given a build, when its bundle is generated, then every page, the stylesheet and the fonts are emitted', async () => {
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
    expect(emitted).toHaveLength(16);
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
    expect(answer.body).toContain('--bf-background');
  });

  it('given the dev server, when a font of the pages is asked for, then it is served as woff2', async () => {
    // Arrange
    const handler = middleware(() => '');
    const font = bifrostFonts().find(({ name }) => name === 'Geist-Regular.woff2');

    // Act
    const answer = await ask(handler, '/pages/fonts/Geist-Regular.woff2');

    // Assert
    expect(answer.type).toBe('font/woff2');
    expect(Buffer.from(answer.body ?? '').equals(readFileSync(font?.path ?? ''))).toBe(true);
  });

  it.each(['/pages/fonts/Other.woff2', '/pages/fonts/OFL-Geist.txt', '/pages/fonts/..%2Ffonts.css', '/pages/fonts/'])(
    "given the dev server, when a font that is not Bifrost's is asked for, then it is passed on: %s",
    async (url) => {
      // Arrange
      const handler = middleware(() => '');

      // Act
      const answer = await ask(handler, url);

      // Assert
      expect(answer).toEqual({ passed: true, error: undefined });
    },
  );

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
