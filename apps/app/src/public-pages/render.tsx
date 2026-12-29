import { renderToStaticMarkup } from 'react-dom/server';

import { bifrostBackground } from '../../scripts/bifrost-files';
import {
  PUBLIC_PAGES,
  PublicPagesNav,
  publicPage,
  RETURN_PAGES,
  type PublicPageSlug,
  type ReturnPageSlug,
} from './PublicPages';

// The public pages as the web image serves them (FR-BL-13, IR-14): static HTML, readable without JavaScript, with the
// stylesheet the build writes beside them (pages/pages.css). The build renders them (scripts/public-pages.ts); nothing
// here runs in the app.

/** Every public page's address. */
export const PUBLIC_PAGE_SLUGS: readonly PublicPageSlug[] = PUBLIC_PAGES.map((page) => page.slug);

/** The addresses of the pages the payment provider returns to, which only the web host serves. */
export const RETURN_PAGE_SLUGS: readonly ReturnPageSlug[] = RETURN_PAGES.map((page) => page.slug);

/** Whether `slug` names a public page. */
export function isPublicPageSlug(slug: string): slug is PublicPageSlug {
  return (PUBLIC_PAGE_SLUGS as readonly string[]).includes(slug);
}

function Document({ slug }: { slug: PublicPageSlug | ReturnPageSlug }) {
  const { title, Content } = publicPage(slug);
  return (
    <html lang="en">
      <head>
        <meta charSet="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <meta name="color-scheme" content="light dark" />
        <meta name="theme-color" media="(prefers-color-scheme: light)" content={bifrostBackground('light')} />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content={bifrostBackground('dark')} />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="icon" type="image/png" sizes="32x32" href="/favicon.png" />
        <link rel="icon" type="image/png" sizes="16x16" href="/favicon-16.png" />
        <link rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <link rel="stylesheet" href="/pages/pages.css" />
        <title>{`${title} · Mosaic`}</title>
      </head>
      <body>
        <header>
          <a href="/" className="brand">
            <img src="/favicon.svg" alt="" aria-hidden="true" width="28" height="28" />
            Mosaic
          </a>
          <PublicPagesNav />
        </header>
        <main>
          <h1>{title}</h1>
          <Content />
        </main>
      </body>
    </html>
  );
}

/** The page at `slug` as a whole HTML document. */
export function renderPublicPage(slug: PublicPageSlug | ReturnPageSlug): string {
  return `<!doctype html>\n${renderToStaticMarkup(<Document slug={slug} />)}\n`;
}
