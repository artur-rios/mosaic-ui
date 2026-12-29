import {
  renderMermaid as draw,
  renderMermaidImage as drawImage,
  type DiagramPalette,
  type DiagramResult,
  type Theme,
} from '@mosaic/core/diagrams';

// Mermaid diagrams (UC-25): drawn by the core's renderer, which the CLI's export draws with too (UC-27, UC-70), here in
// the app's own colors. The app imports the renderer from here alone. Loaded the first time a diagram shows, as Pele
// comes with it.

export type {
  DiagramColors,
  DiagramError,
  DiagramPalette,
  DiagramResult,
  DrawnDiagram,
  Theme,
} from '@mosaic/core/diagrams';

/**
 * Bifrost's colors as Pele's (FR-DG-03): the diagram on the page's background, its text and lines in the text's color,
 * its shapes filled with the raised tone and outlined in the muted color. Typed here because a diagram is an SVG inside
 * an `<img>`, which cannot read the page's variables: a test pins each value to its token.
 */
export const DIAGRAM_COLORS: DiagramPalette = {
  light: {
    bg: '#ffffff',
    fg: '#0a0a0a',
    muted: '#5c5c5c',
    line: '#0a0a0a',
    surface: '#f0f0f0',
    'surface-alt': '#e2e2e2',
    border: '#5c5c5c',
    accent: '#0a6a68',
  },
  dark: {
    bg: '#121212',
    fg: '#ffffff',
    muted: '#b3b3b3',
    line: '#ffffff',
    surface: '#262626',
    'surface-alt': '#2c2c2c',
    border: '#b3b3b3',
    accent: '#40d4d0',
  },
};

/** The core's renderMermaid, in the app's colors. */
export function renderMermaid(text: string, theme: Theme): DiagramResult {
  return draw(text, theme, DIAGRAM_COLORS);
}

/** The core's renderMermaidImage, in the app's colors. */
export function renderMermaidImage(text: string, theme: Theme): DiagramResult {
  return drawImage(text, theme, DIAGRAM_COLORS);
}
