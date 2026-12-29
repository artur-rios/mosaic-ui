import { parse, PeleError, render } from 'pele';

// Mermaid diagrams (UC-25, FR-DG-01 to FR-DG-03): the one module that draws them, for the app and the CLI alike, so Pele
// (`pele`, pinned) can be swapped for another renderer here alone (Technology Stack Document §3.1). It turns a diagram's
// text into a standalone SVG in a theme's colors, or Pele's error; it needs no DOM, so an export (UC-27) can use it as
// it is, in the app's web view or in the CLI's executable. It is `@mosaic/core/diagrams`, apart from the core's index,
// so only what draws diagrams loads Pele.

/** The app's two themes, whose colors a diagram is drawn in. */
export type Theme = 'light' | 'dark';
//
// The SVG is the note's text drawn: it is shown as an image (./diagram-view.ts), which runs no script and loads nothing
// from outside whatever it holds (NFR-19). Pele already escapes the text and filters styles; it is also asked for no
// links and no outside images, so nothing in it leads or loads anywhere when the SVG is saved as a file either.

/** Pele's color variables (`--pele-…`), as the theme gives them. */
export interface DiagramColors {
  bg: string;
  fg: string;
  muted: string;
  line: string;
  surface: string;
  'surface-alt': string;
  border: string;
  accent: string;
}

/** Both themes' colors: what a diagram is drawn with. */
export type DiagramPalette = Readonly<Record<Theme, Readonly<DiagramColors>>>;

/**
 * The colors a diagram is drawn in when no palette is given (FR-DG-03), which the CLI's export uses: the diagram on a
 * note's surface, its text and lines in the text's color, its shapes filled with the page's background and outlined in
 * the muted color, which keeps 3:1 against both. The app draws with a palette of its own. A test of the app pins these
 * values: a change to one changes what the CLI exports.
 */
export const DIAGRAM_COLORS: DiagramPalette = {
  light: {
    bg: '#ffffff',
    fg: '#1f2a44',
    muted: '#5b6478',
    line: '#1f2a44',
    surface: '#f5f1e8',
    'surface-alt': '#d9d2c3',
    border: '#5b6478',
    accent: '#2f7f77',
  },
  dark: {
    bg: '#1f2a44',
    fg: '#f5f1e8',
    muted: '#aab1c2',
    line: '#f5f1e8',
    surface: '#141a2a',
    'surface-alt': '#33405f',
    border: '#aab1c2',
    accent: '#6cc9bf',
  },
};

/**
 * The system's sans serif, which the diagram's text is measured and drawn in: the SVG is shown as an image, where a
 * page's own fonts do not load.
 */
const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

/** A diagram drawn: its SVG, its size in CSS pixels and its accessible name. */
export interface DrawnDiagram {
  svg: string;
  width: number;
  height: number;
  /** The diagram's accessible title, else its title, else “Mermaid diagram”. */
  name: string;
}

/** Why a diagram cannot be drawn: Pele's message, which says where in the text when it can. */
export interface DiagramError {
  error: string;
}

export type DiagramResult = DrawnDiagram | DiagramError;

/**
 * What is drawn most recently, by theme, colors and text: the same diagram again (another view, the other mode) is not
 * redrawn.
 */
const CACHE_SIZE = 64;
const cache = new Map<string, DiagramResult>();

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function nameOf(model: object): string {
  const { accTitle, title } = model as { accTitle?: unknown; title?: unknown };
  return textOf(accTitle) ?? textOf(title) ?? 'Mermaid diagram';
}

function themed(svg: string, width: number, height: number, palette: Readonly<DiagramColors>): string {
  const colors = Object.entries(palette)
    .map(([name, value]) => `--pele-${name}:${value};`)
    .join('');
  // An outer SVG sets the variables Pele's own reads, so the file shows the theme's colors wherever it is opened.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}" style="${colors}--pele-font:${FONT}">${svg}</svg>`;
}

function draw(text: string, palette: Readonly<DiagramColors>): DiagramResult {
  try {
    const model = parse(text);
    const drawn = render(model, { links: false, images: false, fontFamily: FONT });
    return {
      svg: themed(drawn.svg, drawn.width, drawn.height, palette),
      width: drawn.width,
      height: drawn.height,
      name: nameOf(model),
    };
  } catch (error) {
    // Pele's own errors say what is wrong with the text; anything else is Pele failing, never the note's fault.
    return { error: error instanceof PeleError ? error.message : 'The diagram cannot be drawn.' };
  }
}

/**
 * Draws a diagram's text in a theme's colors of `palette` (UC-25 step 2), or answers why it cannot (AF-01). Never
 * throws.
 */
export function renderMermaid(text: string, theme: Theme, palette: DiagramPalette = DIAGRAM_COLORS): DiagramResult {
  const key = `${theme}\n${Object.values(palette[theme]).join(',')}\n${text}`;
  const known = cache.get(key);
  if (known !== undefined) {
    // The most recent is the last one let go when the cache is full.
    cache.delete(key);
    cache.set(key, known);
    return known;
  }
  const result = draw(text, palette[theme]);
  cache.set(key, result);
  if (cache.size > CACHE_SIZE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
  return result;
}

/**
 * Draws a diagram's text as an image file (UC-27, FR-DG-07): the SVG the note shows, in a theme's colors of
 * `palette`, on that theme's background, so the file reads the same wherever it is opened, and as inert as the note's. Answers why it
 * cannot be drawn as renderMermaid does (AF-01: then nothing is exported).
 */
export function renderMermaidImage(
  text: string,
  theme: Theme,
  palette: DiagramPalette = DIAGRAM_COLORS,
): DiagramResult {
  const result = renderMermaid(text, theme, palette);
  if ('error' in result) {
    return result;
  }
  // The outer SVG is ours (themed): its opening tag ends at the first `>`.
  const start = result.svg.indexOf('>') + 1;
  const background = `<rect width="100%" height="100%" fill="${palette[theme].bg}"/>`;
  return { ...result, svg: `${result.svg.slice(0, start)}${background}${result.svg.slice(start)}` };
}
