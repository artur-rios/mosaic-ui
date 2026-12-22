import { JSDOM, VirtualConsole } from 'jsdom';

import { ASSET_BASE, type DrawingAssets } from './drawing-assets';

// The browser Excalidraw draws in when the CLI exports a drawing (UC-27): a jsdom window whose globals are installed
// in this process, made once, before Excalidraw is first loaded. It reaches nothing outside (NFR-19): Excalidraw's
// fonts are read from the executable's assets at an address of the CLI's own (ASSET_BASE), every other request is
// refused without being made, and jsdom loads no resources. jsdom's canvas is a stand-in that only measures text: an
// SVG export draws nothing on a canvas.

/** A font face Excalidraw declared: its family, its file under `fonts/`, and the characters it covers. */
export interface DeclaredFontFace {
  family: string;
  path: string;
  unicodeRange: string;
}

export interface Browser {
  /** The font faces Excalidraw declared so far, in its order. */
  readonly fontFaces: readonly DeclaredFontFace[];
  /** Runs `work` with Excalidraw's requests answered from `assets` and its console quiet. */
  run<T>(assets: DrawingAssets, work: () => Promise<T>): Promise<T>;
  /** Serializes an element of its document as XML. */
  serialize(element: Element): string;
}

let opened: Browser | null = null;

/** The file under `fonts/` a FontFace source names at ASSET_BASE, or null. */
function assetPathIn(source: unknown): string | null {
  if (typeof source !== 'string') {
    return null;
  }
  const prefix = `${ASSET_BASE}fonts/`;
  for (const [, address] of source.matchAll(/url\(([^)]+)\)/gu)) {
    if (address?.startsWith(prefix) === true) {
      return decodeURIComponent(address.slice(prefix.length));
    }
  }
  return null;
}

/** A 2D context that measures text roughly from its font size, and draws nothing. */
function measuringContext(canvas: unknown): object {
  const state: Record<string | symbol, unknown> = { canvas, font: '10px sans-serif', filter: 'none' };
  const measureText = (value: string) => {
    const size = Number(/(\d+(?:\.\d+)?)px/u.exec(String(state.font))?.[1] ?? 10);
    return {
      width: value.length * size * 0.55,
      actualBoundingBoxAscent: size * 0.8,
      actualBoundingBoxDescent: size * 0.2,
      fontBoundingBoxAscent: size * 0.9,
      fontBoundingBoxDescent: size * 0.25,
    };
  };
  return new Proxy(state, {
    has: () => true,
    get: (target, key) => (key in target ? target[key] : key === 'measureText' ? measureText : () => undefined),
    set: (target, key, value) => {
      target[key] = value;
      return true;
    },
  });
}

/** The browser, made at its first use. */
export function openBrowser(): Browser {
  if (opened !== null) {
    return opened;
  }
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body></body></html>', {
    url: 'https://mosaic.invalid/',
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const window = dom.window;
  const properties = window as unknown as Record<string, unknown>;
  const fontFaces: DeclaredFontFace[] = [];

  /** The browser's FontFace as Excalidraw uses it: it declares fonts, which load at once, and notes the CLI's. */
  class StandInFontFace {
    readonly family: string;
    readonly unicodeRange: string;
    readonly style: string;
    readonly weight: string;
    readonly display: string;
    readonly status = 'loaded';

    constructor(family: string, source: unknown, descriptors: Record<string, string | undefined> = {}) {
      this.family = family;
      this.unicodeRange = descriptors.unicodeRange ?? 'U+0-10FFFF';
      this.style = descriptors.style ?? 'normal';
      this.weight = descriptors.weight ?? '400';
      this.display = descriptors.display ?? 'auto';
      const path = assetPathIn(source);
      if (path !== null) {
        fontFaces.push({ family, path, unicodeRange: this.unicodeRange });
      }
    }

    load(): Promise<this> {
      return Promise.resolve(this);
    }
  }

  window.HTMLCanvasElement.prototype.getContext = function getContext(this: unknown, type: string) {
    return type === '2d' ? measuringContext(this) : null;
  } as typeof window.HTMLCanvasElement.prototype.getContext;
  properties.FontFace = StandInFontFace;
  properties.EXCALIDRAW_ASSET_PATH = ASSET_BASE;

  // Excalidraw reaches for the browser's globals by name: those Node.js has not got of its own come from the window.
  const globals = globalThis as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(window)) {
    if (!(key in globals)) {
      globals[key] = properties[key];
    }
  }
  globals.window = window;
  globals.document = window.document;
  globals.FontFace = StandInFontFace;

  opened = {
    fontFaces,
    async run(assets, work) {
      const fetch = globalThis.fetch;
      const quiet = { ...console };
      globalThis.fetch = async (input: string | URL | Request) => {
        const address = input instanceof Request ? input.url : String(input);
        const path = address.startsWith(`${ASSET_BASE}fonts/`)
          ? decodeURIComponent(address.slice(`${ASSET_BASE}fonts/`.length))
          : null;
        if (path === null) {
          throw new TypeError('Mosaic fetches nothing while it exports a drawing.');
        }
        const font = await assets.font(path);
        return font === null
          ? new Response(null, { status: 404 })
          : new Response(new Blob([new Uint8Array(font)]), { headers: { 'Content-Type': 'font/woff2' } });
      };
      for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
        console[level] = () => undefined;
      }
      try {
        return await work();
      } finally {
        globalThis.fetch = fetch;
        Object.assign(console, quiet);
      }
    },
    serialize(element) {
      return new window.XMLSerializer().serializeToString(element);
    },
  };
  return opened;
}
