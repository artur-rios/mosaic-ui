// The web host's public pages (FR-BL-13, IR-14): the features, the prices, the terms, the refund policy and the privacy
// notice, and the pages the payment provider returns to (UC-72, UC-74), rendered to static HTML from the same components the app shows them with (src/public-pages/), so a visitor
// reads them without JavaScript and the app never says something else. The build writes them to `pages/<page>.html`,
// with their stylesheet `pages/pages.css` (web/pages/pages.css), where the web image's nginx serves them at `/<page>`;
// the dev server serves them at the same addresses.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { runnerImport, type Plugin } from 'vite';

/** The module that renders the pages: TSX importing the core, so it is loaded through Vite's own module runner. */
const RENDER_MODULE = fileURLToPath(new URL('../src/public-pages/render.tsx', import.meta.url));

/** The pages' stylesheet. */
const STYLESHEET = fileURLToPath(new URL('../web/pages/pages.css', import.meta.url));

/** Where the build writes the pages, under the app's output, and where they ask for their stylesheet. */
export const PUBLIC_PAGES_FOLDER = 'pages';

/** The addresses the web host answers with a page, as nginx.conf matches them: `/prices` or `/prices/`. */
const PAGE_ADDRESS = /^\/(features|prices|terms|refund-policy|privacy|subscribed|checkout-closed|billing-done)\/?$/u;

interface RenderModule {
  PUBLIC_PAGE_SLUGS: readonly string[];
  RETURN_PAGE_SLUGS: readonly string[];
  renderPublicPage: (slug: string) => string;
}

/** The page an address of the web host serves, or null when it is the app's. */
export function publicPageAt(url: string): string | null {
  const path = new URL(url, 'http://localhost').pathname;
  return PAGE_ADDRESS.exec(path)?.[1] ?? null;
}

/** Every page, rendered: its file under the output, and its HTML. */
export async function renderPublicPages(
  load: (module: string) => Promise<RenderModule> = async (module) => (await runnerImport<RenderModule>(module)).module,
): Promise<{ fileName: string; source: string }[]> {
  const { PUBLIC_PAGE_SLUGS, RETURN_PAGE_SLUGS, renderPublicPage } = await load(RENDER_MODULE);
  return [
    ...[...PUBLIC_PAGE_SLUGS, ...RETURN_PAGE_SLUGS].map((slug) => ({
      fileName: `${PUBLIC_PAGES_FOLDER}/${slug}.html`,
      source: renderPublicPage(slug),
    })),
    { fileName: `${PUBLIC_PAGES_FOLDER}/pages.css`, source: await readFile(STYLESHEET, 'utf8') },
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
        const stylesheet = new URL(url, 'http://localhost').pathname === `/${PUBLIC_PAGES_FOLDER}/pages.css`;
        if (slug === null && !stylesheet) {
          next();
          return;
        }
        void (async () => {
          if (stylesheet) {
            response.setHeader('Content-Type', 'text/css');
            response.end(await readFile(STYLESHEET, 'utf8'));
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
