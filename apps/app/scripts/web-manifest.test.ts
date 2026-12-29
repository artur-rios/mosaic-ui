import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { renderPublicPage } from '../src/public-pages/render';
import { tokens } from '../src/theme/testing/tokens';
import { WEB_MANIFEST } from './web-manifest';

// What the browser draws of Mosaic outside its pages: the installed app's name, icons and colors, the tab's icon and
// the toolbar's color.

const APP = join(import.meta.dirname, '..');

const HEADS: readonly [string, () => string][] = [
  ['the page', () => readFileSync(join(APP, 'index.html'), 'utf8')],
  ['the static pages', () => renderPublicPage('prices')],
];

function headOf(html: string): HTMLHeadElement {
  return new DOMParser().parseFromString(html, 'text/html').head;
}

describe('WEB_MANIFEST', () => {
  it('given the manifest, when read, then its name, start and scope are unchanged, and it has no id', () => {
    // Assert
    expect(WEB_MANIFEST).toMatchObject({
      name: 'Mosaic',
      short_name: 'Mosaic',
      description: 'Notes, drawings, tasks and a Pomodoro, end-to-end encrypted.',
      start_url: '/',
      scope: '/',
      display: 'standalone',
    });
    // Without one, an installed app is known by its start: an `id` added now would make it another app.
    expect(WEB_MANIFEST).not.toHaveProperty('id');
  });

  it("given the manifest's colors, when compared with the logo's tile, then they are its color", () => {
    // Act
    const tile = /<rect [^>]*fill="([^"]+)"/u.exec(readFileSync(join(APP, 'public', 'favicon.svg'), 'utf8'))?.[1];

    // Assert
    expect(tile).toBe('#0a0a0a');
    expect([WEB_MANIFEST.theme_color, WEB_MANIFEST.background_color]).toEqual([tile, tile]);
  });

  it("given the manifest's icons, when read, then each file exists and two are maskable", () => {
    // Assert
    expect(WEB_MANIFEST.icons).toEqual([
      { src: '/icons/Icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/Icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/Icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/icons/Icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' },
    ]);
    expect(WEB_MANIFEST.icons.filter(({ src }) => !existsSync(join(APP, 'public', src)))).toEqual([]);
  });
});

describe('the heads', () => {
  it.each(HEADS)("given %s, when the head is read, then the two theme colors are Bifrost's backgrounds", (_, html) => {
    // Act
    const metas = [...headOf(html()).querySelectorAll('meta[name="theme-color"]')].map((meta) => [
      meta.getAttribute('media'),
      meta.getAttribute('content'),
    ]);

    // Assert
    expect(metas).toEqual([
      ['(prefers-color-scheme: light)', '#ffffff'],
      ['(prefers-color-scheme: dark)', '#121212'],
    ]);
    expect(metas.map(([, color]) => color)).toEqual([
      tokens('light')['--bf-background'],
      tokens('dark')['--bf-background'],
    ]);
  });

  it.each(HEADS)('given %s, when the head is read, then it links the PNG favicons and the touch icon', (_, html) => {
    // Act
    const links = [...headOf(html()).querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')].map((link) =>
      ['rel', 'type', 'sizes', 'href'].map((name) => link.getAttribute(name)),
    );

    // Assert
    expect(links).toEqual([
      ['icon', 'image/svg+xml', null, '/favicon.svg'],
      ['icon', 'image/png', '32x32', '/favicon.png'],
      ['icon', 'image/png', '16x16', '/favicon-16.png'],
      ['icon', 'image/png', '48x48', '/favicon-48.png'],
      ['apple-touch-icon', null, null, '/apple-touch-icon.png'],
    ]);
    expect(links.filter(([, , , href]) => !existsSync(join(APP, 'public', href ?? '')))).toEqual([]);
  });
});
