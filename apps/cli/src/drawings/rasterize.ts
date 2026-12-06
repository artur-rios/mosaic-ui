import { initWasm, Resvg } from '@resvg/resvg-wasm';

import type { DeclaredFontFace } from './browser';
import { PNG_SCALE, type DrawingAssets } from './drawing-assets';

// A drawing's SVG drawn as a PNG by resvg (UC-27), at twice its size. resvg reads TrueType fonts it is given, not the
// WOFF2 inlined in the SVG, and finds a font by the family its file names, which is not always the one Excalidraw writes
// ("Nunito" is "Nunito ExtraLight" in its file): so each text's family is written as its file names it, and its files
// are given Latin first, as resvg takes the first face of a family and looks for a missing character in the next ones.
// System fonts are never read: the image is the same on every machine. Text in a font the CLI does not hold (CJK) is
// left out of the PNG.

/** Excalidraw's own family for text without one of its fonts. */
const DEFAULT_FAMILY = 'Excalifont';

/** Families Excalidraw writes that are drawn with another of its fonts. */
const SAME_AS: Readonly<Record<string, string>> = { Helvetica: 'Liberation Sans' };

let ready: Promise<void> | null = null;

function loadResvg(assets: DrawingAssets): Promise<void> {
  ready ??= assets.resvg().then((wasm) => initWasm(wasm));
  return ready;
}

/** Whether a CSS unicode-range (`U+0000-00FF, U+0131`) holds `codePoint`. */
export function coversCodePoint(unicodeRange: string, codePoint: number): boolean {
  return unicodeRange.split(',').some((range) => {
    const [start, end = start] = range.trim().replace(/^U\+/iu, '').split('-');
    return codePoint >= parseInt(start ?? '', 16) && codePoint <= parseInt(end ?? '', 16);
  });
}

/** The family a TrueType font's naming table gives (its typographic family, else its family), or null. */
export function trueTypeFamily(font: Uint8Array): string | null {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  try {
    const tables = view.getUint16(4);
    for (let table = 0; table < tables; table++) {
      const record = 12 + table * 16;
      if (String.fromCharCode(...font.subarray(record, record + 4)) !== 'name') {
        continue;
      }
      const name = view.getUint32(record + 8);
      const count = view.getUint16(name + 2);
      const strings = name + view.getUint16(name + 4);
      const found = new Map<number, string>();
      for (let entry = 0; entry < count; entry++) {
        const at = name + 6 + entry * 12;
        const platform = view.getUint16(at);
        const nameId = view.getUint16(at + 6);
        if (platform !== 3 || (nameId !== 1 && nameId !== 16) || found.has(nameId)) {
          continue;
        }
        const start = strings + view.getUint16(at + 10);
        let value = '';
        for (let char = 0; char < view.getUint16(at + 8); char += 2) {
          value += String.fromCharCode(view.getUint16(start + char));
        }
        found.set(nameId, value);
      }
      return found.get(16) ?? found.get(1) ?? null;
    }
  } catch {
    // Not a TrueType font, or a cut one: it names nothing.
  }
  return null;
}

/** The first family of a CSS font-family list, unquoted. */
function firstFamily(list: string): string {
  return (list.split(',')[0] ?? '').trim().replace(/^(["'])(.*)\1$/u, '$2');
}

interface LoadedFamily {
  /** The family its files name. */
  name: string;
  files: Uint8Array[];
}

/** A family's TrueType files, those that hold Latin letters first; null when the CLI holds none of them. */
async function loadFamily(
  family: string,
  faces: readonly DeclaredFontFace[],
  assets: DrawingAssets,
): Promise<LoadedFamily | null> {
  const own = faces.filter((face) => face.family === (SAME_AS[family] ?? family));
  const latinFirst = [
    ...own.filter((face) => coversCodePoint(face.unicodeRange, 0x61)),
    ...own.filter((face) => !coversCodePoint(face.unicodeRange, 0x61)),
  ];
  const files: Uint8Array[] = [];
  for (const face of latinFirst) {
    const file = await assets.trueTypeFont(face.path);
    if (file !== null) {
      files.push(file);
    }
  }
  const name = files.map(trueTypeFamily).find((found) => found !== null);
  return name === undefined ? null : { name, files };
}

/** The SVG as a PNG at twice its size, with the fonts of `faces` the CLI holds. */
export async function rasterize(
  svg: string,
  faces: readonly DeclaredFontFace[],
  assets: DrawingAssets,
): Promise<Uint8Array> {
  await loadResvg(assets);
  const used = new Set([DEFAULT_FAMILY]);
  for (const [, list] of svg.matchAll(/\sfont-family="([^"]*)"/gu)) {
    used.add(firstFamily(list ?? ''));
  }
  const families = new Map<string, LoadedFamily>();
  for (const family of used) {
    const loaded = await loadFamily(family, faces, assets);
    if (loaded !== null) {
      families.set(family, loaded);
    }
  }
  const named = svg.replace(/(\sfont-family=")([^"]*)(")/gu, (whole, before: string, list: string, after: string) => {
    const loaded = families.get(firstFamily(list));
    return loaded === undefined ? whole : `${before}${loaded.name}${after}`;
  });
  const resvg = new Resvg(named, {
    fitTo: { mode: 'zoom', value: PNG_SCALE },
    font: {
      fontBuffers: [...families.values()].flatMap((family) => family.files),
      loadSystemFonts: false,
      defaultFontFamily: families.get(DEFAULT_FAMILY)?.name ?? DEFAULT_FAMILY,
    },
  });
  try {
    const image = resvg.render();
    try {
      return image.asPng();
    } finally {
      image.free();
    }
  } finally {
    resvg.free();
  }
}
