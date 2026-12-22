// What the CLI's bundle needs for `mosaic drawing export` (UC-27), which runs Excalidraw under jsdom inside the
// executable, reaching nothing outside (NFR-19). Excalidraw loads its fonts by address, from
// `window.EXCALIDRAW_ASSET_PATH` and, when that fails, from a CDN (esm.sh) written into its code: the fallback is
// rewritten to the CLI's own asset address (src/drawings/browser.ts answers it from the executable's assets), and the
// bundle fails if any of it still names a CDN, so a newer Excalidraw that loads from elsewhere stops the build. jsdom
// looks for its synchronous XMLHttpRequest worker as a file beside it, which an executable has not got: the CLI makes
// no such request, so the lookup is rewritten away. Both rewrites fail the build when they are no longer found. The
// bundle's build also writes what the export draws with under dist/drawing-assets, with a list of them by key,
// dist/drawing-assets.json, which build-sea.ts embeds in the executables (scripts/drawing-assets.ts).
import { fileURLToPath } from 'node:url';

import type { Plugin } from 'vite';

import { ASSET_BASE, SEA_KEYS } from '../src/drawings/drawing-assets';
import { seaAssets } from './drawing-assets';

/** Addresses of CDNs that no bundled code may name. */
const CDN = /https:\/\/(?:esm\.sh|unpkg\.com|cdn\.jsdelivr\.net)\//u;

/** Excalidraw's fallback base for its fonts: a CDN address of the package's `dist/prod/` (0.18, dev and prod builds). */
const FALLBACK = /"ASSETS_FALLBACK_URL",\s*`https:\/\/esm\.sh\/\$\{.*?\}\/dist\/prod\/`/u;

/** jsdom's lookup of its synchronous XMLHttpRequest worker beside its module. */
const SYNC_XHR_WORKER = 'require.resolve("./xhr-sync-worker.js")';

const EXCALIDRAW = '@excalidraw/excalidraw/dist/';
const JSDOM_XHR = '/jsdom/lib/jsdom/living/xhr/XMLHttpRequest-impl.js';

/** `code` with Excalidraw's CDN fallback rewritten to the CLI's asset address; null when it holds none. */
export function withOwnFallback(code: string): string | null {
  return FALLBACK.test(code) ? code.replace(FALLBACK, `"ASSETS_FALLBACK_URL",${JSON.stringify(ASSET_BASE)}`) : null;
}

/** `code` with jsdom's worker lookup replaced by a name that is no file; null when it holds none. */
export function withoutSyncXhrWorker(code: string): string | null {
  return code.includes(SYNC_XHR_WORKER) ? code.replace(SYNC_XHR_WORKER, '"mosaic:no-synchronous-requests"') : null;
}

/** What the bundle gives Excalidraw for its Mermaid conversion (scripts/no-mermaid.ts): the CLI pastes nothing. */
export const NO_MERMAID = fileURLToPath(new URL('./no-mermaid.ts', import.meta.url));

function normalized(id: string): string {
  return id.split('\\').join('/');
}

export interface DrawingBundleOptions {
  /** The assets by key: the pinned packages' (scripts/drawing-assets.ts) by default. */
  assets?: () => Promise<Map<string, Uint8Array>>;
}

/** The plugin: see above. */
export function drawingBundle({ assets = seaAssets }: DrawingBundleOptions = {}): Plugin {
  const rewritten = { excalidraw: false, jsdom: false };
  return {
    name: 'mosaic:drawing-bundle',
    transform(code, id) {
      const path = normalized(id);
      if (path.includes(EXCALIDRAW)) {
        const own = withOwnFallback(code);
        rewritten.excalidraw ||= own !== null;
        return own === null ? null : { code: own, map: null };
      }
      if (path.endsWith(JSDOM_XHR)) {
        const own = withoutSyncXhrWorker(code);
        rewritten.jsdom ||= own !== null;
        return own === null ? null : { code: own, map: null };
      }
      return null;
    },
    async generateBundle(_options, bundle) {
      const modules = new Set<string>();
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') {
          continue;
        }
        if (CDN.test(output.code)) {
          this.error(
            `${output.fileName} names a CDN: Excalidraw would load from outside the executable (NFR-19). Check what ` +
              'the new @excalidraw/excalidraw loads, and rewrite it in apps/cli/scripts/drawing-bundle.ts.',
          );
        }
        for (const id of Object.keys(output.modules)) {
          modules.add(normalized(id));
        }
      }
      const has = (part: string) => [...modules].some((id) => id.includes(part));
      if (has(EXCALIDRAW) && !rewritten.excalidraw) {
        this.error("Excalidraw's font fallback was not found to rewrite: check apps/cli/scripts/drawing-bundle.ts.");
      }
      if (has(JSDOM_XHR) && !rewritten.jsdom) {
        this.error("jsdom's XMLHttpRequest worker was not found to rewrite: check apps/cli/scripts/drawing-bundle.ts.");
      }
      // The renderer itself, by the key the executable loads it with, then what it draws with.
      const listed: Record<string, string> = {};
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk' && output.fileName === SEA_KEYS.renderer) {
          listed[SEA_KEYS.renderer] = output.fileName;
        }
      }
      for (const [key, source] of await assets()) {
        listed[key] = `drawing-assets/${key}`;
        this.emitFile({ type: 'asset', fileName: listed[key], source });
      }
      this.emitFile({ type: 'asset', fileName: 'drawing-assets.json', source: JSON.stringify(listed) });
    },
  };
}
