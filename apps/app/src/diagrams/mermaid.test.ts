import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  DIAGRAM_COLORS as CORE_COLORS,
  renderMermaid as coreRenderMermaid,
  renderMermaidImage as coreRenderMermaidImage,
  type DiagramColors,
  type DiagramPalette,
} from '@mosaic/core/diagrams';
import { describe, expect, it } from 'vitest';

import { DIAGRAM_COLORS, renderMermaid, renderMermaidImage } from './mermaid';

// Vitest empties the CSS a test imports, even raw: the theme's file is read as it is.
const themeCss = readFileSync(join(import.meta.dirname, '../theme/theme.css'), 'utf8');

const FLOWCHART = 'flowchart LR\n  A[Start] --> B{Ready?}\n  B -->|yes| C[Done]';

/** What must never be in a diagram's SVG: anything that runs, links, or loads from outside (NFR-19). */
const UNSAFE = [
  /<script/iu,
  /\son[a-z]+\s*=/iu,
  /<foreignObject/iu,
  /href/iu,
  /<image/iu,
  /<style/iu,
  /url\((?!#)/iu,
  /=\s*"\s*javascript:/iu,
  /evil\.example/iu,
];

function drawn(text: string, theme: 'light' | 'dark' = 'light') {
  const result = renderMermaid(text, theme);
  if ('error' in result) {
    throw new Error(`Expected a diagram, got: ${result.error}`);
  }
  return result;
}

/** The custom properties a block of theme.css sets, by name without their `--mosaic-` prefix. */
function themeVariables(selector: string): Record<string, string> {
  const start = themeCss.indexOf(`${selector} {`);
  const block = themeCss.slice(start, themeCss.indexOf('}', start));
  const variables: Record<string, string> = {};
  for (const [, name, value] of block.matchAll(/--mosaic-([a-z-]+):\s*([^;]+);/gu)) {
    if (name !== undefined && value !== undefined) {
      variables[name] = value;
    }
  }
  return variables;
}

describe('renderMermaid (UC-25 step 2, FR-DG-01)', () => {
  it('given a valid flowchart, when rendered, then answers its SVG with its size and the default name', () => {
    // Act
    const diagram = drawn(FLOWCHART);

    // Assert
    expect(diagram.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(diagram.svg).toContain('>Start</text>');
    expect(diagram.svg).toContain('>Done</text>');
    expect(diagram.width).toBeGreaterThan(0);
    expect(diagram.height).toBeGreaterThan(0);
    expect(diagram.svg).toContain(`width="${String(diagram.width)}" height="${String(diagram.height)}"`);
    expect(diagram.name).toBe('Mermaid diagram');
  });

  it.each([
    ['an accessible title', 'flowchart LR\n  accTitle: Release flow\n  A --> B', 'Release flow'],
    ['a title', '---\ntitle: Release flow\n---\nflowchart LR\n  A --> B', 'Release flow'],
    ['both', '---\ntitle: Shown title\n---\nflowchart LR\n  accTitle: Spoken title\n  A --> B', 'Spoken title'],
    ['a pie title', 'pie title Pets\n  "Dogs" : 3\n  "Cats" : 2', 'Pets'],
  ])('given a diagram with %s, when rendered, then it is named by it', (_, text, name) => {
    // Act
    const diagram = drawn(text);

    // Assert
    expect(diagram.name).toBe(name);
  });

  it.each([
    ['sequence', 'sequenceDiagram\n  Alice->>Bob: Hello'],
    ['class', 'classDiagram\n  Animal <|-- Duck'],
    ['state', 'stateDiagram-v2\n  [*] --> Still\n  Still --> [*]'],
    ['pie', 'pie\n  "A" : 1\n  "B" : 2'],
    ['gantt', 'gantt\n  dateFormat YYYY-MM-DD\n  section S\n  Task :a1, 2026-01-01, 3d'],
  ])('given a %s diagram, when rendered, then answers its SVG', (_, text) => {
    // Act
    const result = renderMermaid(text, 'light');

    // Assert
    expect('svg' in result).toBe(true);
  });
});

describe('renderMermaid errors (UC-25 AF-01, FR-DG-02)', () => {
  it('given invalid diagram text, when rendered, then answers the parser’s error and no SVG', () => {
    // Act
    const result = renderMermaid('flowchart LR\n  A --> \n  [[[', 'light');

    // Assert
    expect(result).toEqual({ error: expect.stringContaining('Parse error on line 3') as unknown });
    expect('svg' in result).toBe(false);
  });

  it('given text of no diagram type, when rendered, then answers that no diagram type is found', () => {
    // Act
    const result = renderMermaid('this is not a diagram', 'light');

    // Assert
    expect(result).toEqual({ error: 'No diagram type detected for the given text.' });
  });

  it('given very long text, when rendered, then answers the size limit quickly instead of drawing it', () => {
    // Arrange
    const text = `flowchart TD\n${'  A --> B\n'.repeat(10_000)}`;
    const started = performance.now();

    // Act
    const result = renderMermaid(text, 'light');

    // Assert
    expect(result).toEqual({ error: expect.stringContaining('limit') as unknown });
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('renderMermaid colors (UC-25 AF-02, FR-DG-03)', () => {
  it.each(['light', 'dark'] as const)(
    'given the %s theme, when rendered, then the SVG carries the theme’s colors as Pele’s variables',
    (theme) => {
      // Act
      const diagram = drawn(FLOWCHART, theme);

      // Assert
      const colors = DIAGRAM_COLORS[theme];
      const outer = diagram.svg.slice(0, diagram.svg.indexOf('>'));
      for (const [name, value] of Object.entries(colors)) {
        expect(outer).toContain(`--pele-${name}:${value};`);
      }
    },
  );

  it('given the two themes, when their colors are compared to the app’s, then they are the theme’s own', () => {
    // Arrange
    const light = themeVariables(':root');
    const dark = themeVariables(":root[data-theme='dark']");

    // Act
    const used = [light, dark].map((mosaic) => ({
      bg: mosaic.surface,
      fg: mosaic.text,
      muted: mosaic.muted,
      line: mosaic.text,
      surface: mosaic.background,
      'surface-alt': mosaic.border,
      border: mosaic.muted,
      accent: mosaic.accent,
    }));

    // Assert
    expect(DIAGRAM_COLORS.light).toEqual(used[0]);
    expect(DIAGRAM_COLORS.dark).toEqual(used[1]);
  });

  it('given the same text in the other theme, when rendered, then it is drawn again in that theme’s colors', () => {
    // Act
    const light = drawn(FLOWCHART, 'light');
    const dark = drawn(FLOWCHART, 'dark');

    // Assert
    expect(dark).not.toBe(light);
    expect(dark.svg).toContain(`--pele-fg:${DIAGRAM_COLORS.dark.fg};`);
    expect(light.svg).toContain(`--pele-fg:${DIAGRAM_COLORS.light.fg};`);
  });
});

/** A palette that is neither the core's nor the app's: every role the one color, with its own background. */
function palette(color: string, background: string): DiagramPalette {
  const colors: DiagramColors = {
    bg: background,
    fg: color,
    muted: color,
    line: color,
    surface: color,
    'surface-alt': color,
    border: color,
    accent: color,
  };
  return { light: colors, dark: colors };
}

describe("the core's colors, and another palette in their place", () => {
  it("given the core's default colors, when read, then they are the released ones, which the CLI exports with", () => {
    // Assert
    expect(CORE_COLORS).toEqual({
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
    });
  });

  it('given a palette of its own, when the core draws, then the SVG carries that palette and its image is filled with its background', () => {
    // Arrange
    const own = palette('#112233', '#445566');

    // Act
    const diagram = coreRenderMermaid(FLOWCHART, 'light', own);
    const image = coreRenderMermaidImage(FLOWCHART, 'light', own);

    // Assert
    const svg = 'svg' in diagram ? diagram.svg : '';
    const outer = svg.slice(0, svg.indexOf('>'));
    for (const [name, value] of Object.entries(own.light)) {
      expect(outer).toContain(`--pele-${name}:${value};`);
    }
    expect('svg' in image ? image.svg : '').toContain('<rect width="100%" height="100%" fill="#445566"/>');
  });

  it('given the same text drawn with two palettes, when each is drawn again, then each keeps its own colors', () => {
    // Arrange
    const text = `${FLOWCHART}\n  C --> D[Palettes]`;
    const one = palette('#111111', '#aaaaaa');
    const other = palette('#222222', '#bbbbbb');
    const first = coreRenderMermaid(text, 'light', one);
    const second = coreRenderMermaid(text, 'light', other);

    // Act
    const firstAgain = coreRenderMermaid(text, 'light', one);
    const secondAgain = coreRenderMermaid(text, 'light', other);

    // Assert
    expect(firstAgain).toBe(first);
    expect(secondAgain).toBe(second);
    expect('svg' in firstAgain ? firstAgain.svg : '').toContain('--pele-fg:#111111;');
    expect('svg' in secondAgain ? secondAgain.svg : '').toContain('--pele-fg:#222222;');
  });
});

describe('renderMermaid cache', () => {
  it('given the same text and theme again, when rendered, then answers what it drew before without drawing again', () => {
    // Arrange
    const text = `${FLOWCHART}\n  C --> D[Cached]`;
    const first = renderMermaid(text, 'dark');

    // Act
    const second = renderMermaid(text, 'dark');

    // Assert
    expect(second).toBe(first);
  });

  it('given many diagrams drawn since, when the first is rendered again, then it is drawn again', () => {
    // Arrange
    const first = renderMermaid('flowchart LR\n  First --> B', 'light');
    for (let index = 0; index < 64; index++) {
      renderMermaid(`flowchart LR\n  N${String(index)} --> B`, 'light');
    }

    // Act
    const again = renderMermaid('flowchart LR\n  First --> B', 'light');

    // Assert
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
  });

  it('given an invalid text again, when rendered, then answers the same error', () => {
    // Arrange
    const first = renderMermaid('flowchart LR\n  A --> [[[', 'light');

    // Act
    const second = renderMermaid('flowchart LR\n  A --> [[[', 'light');

    // Assert
    expect(second).toBe(first);
  });
});

describe('renderMermaid with hostile text (NFR-19)', () => {
  it.each([
    ['a script in a label', 'flowchart LR\n  A["<script>window.__pwned = 1</script>"] --> B'],
    ['an image with a handler in a label', 'flowchart LR\n  A["<img src=x onerror=window.__pwned=1>"] --> B'],
    ['a javascript: click', 'flowchart LR\n  A --> B\n  click A "javascript:window.__pwned = 1"'],
    ['a callback click', 'flowchart LR\n  A --> B\n  click A call alert(1)'],
    ['a web link click', 'flowchart LR\n  A --> B\n  click B href "https://evil.example/" _blank'],
    [
      'a link in Markdown text',
      'flowchart LR\n  A["`[x](javascript:alert(1)) <a href=\'https://evil.example\'>y</a>`"] --> B',
    ],
    ['an outside image', 'flowchart LR\n  A@{ img: "https://evil.example/i.png", label: "img" } --> B'],
    ['an icon', 'flowchart LR\n  A@{ icon: "fa:user", form: "square", label: "x" } --> B'],
    ['math', 'flowchart LR\n  A["$$x^2$$"] --> B'],
    [
      'an init directive with CSS and a font',
      '%%{init: {"themeCSS": ".node rect { fill: url(https://evil.example/x) }", "fontFamily": "\\"><script>alert(1)</script>", "themeVariables": {"primaryColor": "url(https://evil.example/y)"}}}%%\nflowchart LR\n  A --> B',
    ],
    [
      'front matter colors',
      '---\nconfig:\n  themeVariables:\n    pie1: "url(https://evil.example/p)"\n    pie2: "red;background:url(https://evil.example/q)"\n---\npie title Pets\n  "Dogs" : 3\n  "Cats<script>" : 2',
    ],
    [
      'sequence links',
      'sequenceDiagram\n  link Alice: Home @ https://evil.example/d\n  Alice->>Bob: <script>alert(1)</script>',
    ],
  ])('given %s, when rendered, then nothing in the SVG can run, link or load', (_, text) => {
    // Act
    const result = renderMermaid(text, 'light');

    // Assert
    const svg = 'svg' in result ? result.svg : '';
    for (const pattern of UNSAFE) {
      expect(svg).not.toMatch(pattern);
    }
  });

  it('given HTML entities in a label, when rendered, then they stay text', () => {
    // Act
    const diagram = drawn('flowchart LR\n  A["&lt;b&gt;bold&lt;/b&gt; &amp; #60;script#62;"] --> B');

    // Assert
    expect(diagram.svg).not.toMatch(/<b>|<script/iu);
    expect(diagram.svg).toContain('&lt;b&gt;');
  });
});

describe('renderMermaidImage (UC-27, FR-DG-07)', () => {
  it.each(['light', 'dark'] as const)(
    "given a valid diagram in the %s theme, when drawn as an image, then it is the diagram on the theme's background, standalone and inert",
    (theme) => {
      // Act
      const image = renderMermaidImage(FLOWCHART, theme);

      // Assert
      if ('error' in image) {
        throw new Error(image.error);
      }
      const shown = drawn(FLOWCHART, theme);
      expect(image.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
      expect(image.svg).toContain(`<rect width="100%" height="100%" fill="${DIAGRAM_COLORS[theme].bg}"/>`);
      expect(image.svg).toContain(`--pele-fg:${DIAGRAM_COLORS[theme].fg};`);
      expect(image.svg).toContain('>Start</text>');
      expect({ width: image.width, height: image.height, name: image.name }).toEqual({
        width: shown.width,
        height: shown.height,
        name: shown.name,
      });
      for (const pattern of UNSAFE) {
        expect(image.svg).not.toMatch(pattern);
      }
    },
  );

  it('given an invalid diagram, when drawn as an image, then answers why it cannot be (AF-01)', () => {
    // Act
    const image = renderMermaidImage('flowchart LR\n  A -->', 'light');

    // Assert
    expect(Object.keys(image)).toEqual(['error']);
  });
});
