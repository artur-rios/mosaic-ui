// The web host's public pages (FR-BL-13, IR-14): the features, the prices, the terms, the refund policy and the privacy
// notice, and the pages the payment provider returns to (UC-72, UC-74), rendered to static HTML from the same components the app shows them with (src/public-pages/), so a visitor
// reads them without JavaScript and the app never says something else. The build writes them to `pages/<page>.html`,
// with their stylesheet `pages/pages.css` (Bifrost's variables and fonts, then web/pages/pages.css) and the fonts it
// loads in `pages/fonts/`, where the web image's nginx serves the pages at `/<page>`; the dev server serves them all at
// the same addresses.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { runnerImport, type Plugin } from 'vite';

import { bifrostFile, bifrostFonts } from './bifrost-files';

/** The module that renders the pages: TSX importing the core, so it is loaded through Vite's own module runner. */
const RENDER_MODULE = fileURLToPath(new URL('../src/public-pages/render.tsx', import.meta.url));

/** What the pages' stylesheet is made of, in order: Bifrost's, which nothing bundles for them, then the pages' own. */
const STYLESHEETS = [
  bifrostFile('fonts.css'),
  bifrostFile('bifrost.css'),
  bifrostFile('accent-mosaic.css'),
  fileURLToPath(new URL('../web/pages/pages.css', import.meta.url)),
];

/** Where the build writes the pages, under the app's output, and where they ask for their stylesheet. */
export const PUBLIC_PAGES_FOLDER = 'pages';

/** The addresses the web host answers with a page, as nginx.conf matches them: `/prices` or `/prices/`. */
const PAGE_ADDRESS = /^\/(features|prices|terms|refund-policy|privacy|subscribed|checkout-closed|billing-done)\/?$/u;

interface RenderModule {
  PUBLIC_PAGE_SLUGS: readonly string[];
  RETURN_PAGE_SLUGS: readonly string[];
  renderPublicPage: (slug: string) => string;
}

/** The pages' stylesheet, whole: the fonts it names (`./fonts/<name>`) are beside it. */
async function pagesStylesheet(): Promise<string> {
  return (await Promise.all(STYLESHEETS.map((path) => readFile(path, 'utf8')))).join('\n');
}

/** The page an address of the web host serves, or null when it is the app's. */
export function publicPageAt(url: string): string | null {
  const path = new URL(url, 'http://localhost').pathname;
  return PAGE_ADDRESS.exec(path)?.[1] ?? null;
}

/** Every page, rendered, then their stylesheet and its fonts: each file under the output, and what it holds. */
export async function renderPublicPages(
  load: (module: string) => Promise<RenderModule> = async (module) => (await runnerImport<RenderModule>(module)).module,
): Promise<{ fileName: string; source: string | Uint8Array }[]> {
  const { PUBLIC_PAGE_SLUGS, RETURN_PAGE_SLUGS, renderPublicPage } = await load(RENDER_MODULE);
  return [
    ...[...PUBLIC_PAGE_SLUGS, ...RETURN_PAGE_SLUGS].map((slug) => ({
      fileName: `${PUBLIC_PAGES_FOLDER}/${slug}.html`,
      source: renderPublicPage(slug),
    })),
    { fileName: `${PUBLIC_PAGES_FOLDER}/pages.css`, source: await pagesStylesheet() },
    ...(await Promise.all(
      bifrostFonts().map(async ({ name, path }) => ({
        fileName: `${PUBLIC_PAGES_FOLDER}/fonts/${name}`,
        source: await readFile(path),
      })),
    )),
  ];
}

export function publicPages(): Plugin {
  return {
    name: 'mosaic-public-pages',
    async generateBundle() {
      for (const { fileName, source } of await renderPublicPages()) {
        this.emitFile({ type: 'asset', fileName, source });
      }
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = request.url ?? '/';
        const slug = publicPageAt(url);
        const { pathname } = new URL(url, 'http://localhost');
        const stylesheet = pathname === `/${PUBLIC_PAGES_FOLDER}/pages.css`;
        const font = bifrostFonts().find(({ name }) => pathname === `/${PUBLIC_PAGES_FOLDER}/fonts/${name}`);
        if (slug === null && !stylesheet && font === undefined) {
          next();
          return;
        }
        void (async () => {
          if (stylesheet) {
            response.setHeader('Content-Type', 'text/css');
            response.end(await pagesStylesheet());
            return;
          }
          if (font !== undefined) {
            response.setHeader('Content-Type', 'font/woff2');
            response.end(await readFile(font.path));
            return;
          }
          const module = (await server.ssrLoadModule(RENDER_MODULE)) as RenderModule;
          response.setHeader('Content-Type', 'text/html; charset=utf-8');
          response.end(module.renderPublicPage(slug ?? ''));
        })().catch(next);
      });
    },
  };
}
