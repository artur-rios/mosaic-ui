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

/** The fonts a Mermaid diagram's PNG is drawn with (UC-27, UC-70): the CLI's sans-serif and monospace ones. */
const DIAGRAM_FONTS = {
  sans: 'Liberation/LiberationSans-Regular.woff2',
  mono: 'Cascadia/CascadiaCode-Regular.woff2',
} as const;

/** `var(--name)` or `var(--name, fallback)`, its fallback holding no parenthesis (Pele's never do). */
const VARIABLE = /var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*?))?\s*\)/gu;

/**
 * A Mermaid diagram's SVG as resvg can draw it. Its colors and font are CSS custom properties, the theme's set on the
 * outer element and read by Pele's, which resvg does not resolve: each `var()` is written out as its value, the font
 * families named as the CLI's fonts name themselves (`sans`, else `mono` for Pele's monospace text). Nothing else
 * changes.
 */
export function diagramForResvg(svg: string, sans: string, mono: string): string {
  const declared = new Map<string, string>();
  for (const [, name, value] of svg.matchAll(/(--[\w-]+)\s*:\s*([^;"]*)/gu)) {
    if (name !== undefined && value !== undefined && !declared.has(name)) {
      declared.set(name, value.trim());
    }
  }
  const resolve = (text: string, depth = 0): string =>
    depth > 8
      ? text
      : text.replace(VARIABLE, (_whole, name: string, fallback: string | undefined) =>
          resolve(declared.get(name) ?? fallback ?? '', depth + 1),
        );
  const quoted = (family: string) => `'${family}'`;
  return svg
    .replace(/\sstyle="([^"]*)"/gu, (_whole, style: string) => {
      const kept = style
        .split(';')
        .filter((declaration) => !declaration.trim().startsWith('--'))
        .map((declaration) => {
          const [property = '', ...value] = declaration.split(':');
          const resolved = resolve(value.join(':'));
          if (property.trim() === 'font-family') {
            return `font-family:${quoted(resolved.includes('monospace') ? mono : sans)}`;
          }
          return value.length === 0 ? declaration : `${property}:${resolved}`;
        });
      return ` style="${kept.join(';').replaceAll('"', "'")}"`;
    })
    .replace(/(\s[a-z-]+=")([^"]*var\([^"]*)(")/gu, (_whole, before: string, value: string, after: string) => {
      const resolved = resolve(value);
      return before.trim() === 'font-family="'
        ? `${before}${resolved.includes('monospace') ? mono : sans}${after}`
        : `${before}${resolved}${after}`;
    })
    .replace(/(\sfont-family=")([^"]*)(")/gu, (_whole, before: string, list: string, after: string) =>
      list.includes('monospace') ? `${before}${mono}${after}` : `${before}${sans}${after}`,
    );
}

/** A Mermaid diagram's SVG (UC-27, FR-DG-07) as a PNG at twice its size, its text in the CLI's own fonts. */
export async function rasterizeDiagram(svg: string, assets: DrawingAssets): Promise<Uint8Array> {
  await loadResvg(assets);
  const sansFile = await assets.trueTypeFont(DIAGRAM_FONTS.sans);
  const monoFile = await assets.trueTypeFont(DIAGRAM_FONTS.mono);
  const sans = (sansFile === null ? null : trueTypeFamily(sansFile)) ?? 'Liberation Sans';
  const mono = (monoFile === null ? null : trueTypeFamily(monoFile)) ?? sans;
  const resvg = new Resvg(diagramForResvg(svg, sans, mono), {
    fitTo: { mode: 'zoom', value: PNG_SCALE },
    font: {
      fontBuffers: [sansFile, monoFile].filter((file) => file !== null),
      loadSystemFonts: false,
      defaultFontFamily: sans,
      sansSerifFamily: sans,
      monospaceFamily: mono,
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
