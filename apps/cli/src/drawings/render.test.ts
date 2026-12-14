import { inflateSync } from 'node:zlib';

import type { DrawingScene } from '@mosaic/core';
import { DIAGRAM_COLORS, renderMermaidImage } from '@mosaic/core/diagrams';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { packageDrawingAssets } from '../../scripts/drawing-assets';
import { diagramForResvg } from './rasterize';
import { renderDiagram, renderDrawing } from './render';

// Excalidraw and resvg as the executable runs them, under jsdom, with the fonts it holds: slower than the other tests.
vi.setConfig({ testTimeout: 60_000 });

const decoder = new TextDecoder();

function element(type: string, id: string, extra: Record<string, unknown>): Record<string, unknown> {
  return {
    type,
    id,
    x: 0,
    y: 0,
    width: 200,
    height: 100,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: null,
    seed: 7,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    index: `a${id}`,
    ...extra,
  };
}

function text(id: string, value: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return element('text', id, {
    x: 20,
    y: 30,
    width: 160,
    height: 25,
    text: value,
    originalText: value,
    fontSize: 20,
    fontFamily: 5,
    textAlign: 'left',
    verticalAlign: 'top',
    containerId: null,
    lineHeight: 1.25,
    autoResize: true,
    ...extra,
  });
}

function scene(...elements: Record<string, unknown>[]): DrawingScene {
  return { elements, appState: { viewBackgroundColor: '#ffffff' }, files: {} };
}

const rectangleAndText = scene(element('rectangle', '1', {}), text('2', 'Quarterly plan'));

/** The width and height an SVG says it has. */
function svgSize(svg: string): { width: number; height: number } {
  const tag = /<svg\b[^>]*>/u.exec(svg)?.[0] ?? '';
  return {
    width: Number(/\swidth="([\d.]+)"/u.exec(tag)?.[1]),
    height: Number(/\sheight="([\d.]+)"/u.exec(tag)?.[1]),
  };
}

/** A PNG's chunks, by type, in order. */
function pngChunks(png: Uint8Array): { type: string; data: Buffer }[] {
  const bytes = Buffer.from(png);
  const chunks: { type: string; data: Buffer }[] = [];
  for (let at = 8; at < bytes.length;) {
    const length = bytes.readUInt32BE(at);
    chunks.push({ type: bytes.toString('latin1', at + 4, at + 8), data: bytes.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return chunks;
}

function pngSize(png: Uint8Array): { width: number; height: number } {
  const header = pngChunks(png).find((chunk) => chunk.type === 'IHDR')?.data ?? Buffer.alloc(8);
  return { width: header.readUInt32BE(0), height: header.readUInt32BE(4) };
}

/** How many different byte values the PNG's image data holds: a few for a blank image, many for drawn text. */
function pixelVariety(png: Uint8Array): number {
  const data = inflateSync(
    Buffer.concat(
      pngChunks(png)
        .filter((chunk) => chunk.type === 'IDAT')
        .map((chunk) => chunk.data),
    ),
  );
  return new Set(data).size;
}

/** Addresses an SVG names, but the XML namespaces it declares. */
function addressesIn(svg: string): string[] {
  return [...svg.matchAll(/[a-z][a-z0-9+.-]*:\/\/?[^\s"')]+/giu)]
    .map(([address]) => address)
    .filter((address) => !address.startsWith('http://www.w3.org/'));
}

describe('renderDrawing (UC-27, FR-DG-08)', () => {
  const realFetch = globalThis.fetch;
  const network = vi.fn<typeof fetch>(() => Promise.reject(new Error('The export reached the network.')));

  beforeEach(() => {
    globalThis.fetch = network;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    network.mockClear();
  });

  it('given a shape and text, when exported as SVG, then it is a standalone SVG with its font inlined and no address', async () => {
    // Arrange
    const assets = packageDrawingAssets();

    // Act
    const svg = decoder.decode(await renderDrawing(rectangleAndText, 'svg', assets));

    // Assert
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/u);
    expect(svg.match(/\sxmlns="/gu)).toHaveLength(1);
    expect(svg).toContain('Quarterly plan');
    expect(svg).toMatch(/@font-face \{ font-family: Excalifont; src: url\(data:font\/woff2;base64,/u);
    expect(addressesIn(svg)).toEqual([]);
    expect(svg.trimEnd()).toMatch(/<\/svg>$/u);
  });

  it('given a shape and text, when exported as PNG, then it is a PNG at twice the SVG size with the text drawn', async () => {
    // Arrange
    const assets = packageDrawingAssets();
    const svg = decoder.decode(await renderDrawing(rectangleAndText, 'svg', assets));
    const onlyText = await renderDrawing(scene(text('2', 'Quarterly plan')), 'png', assets);

    // Act
    const png = await renderDrawing(rectangleAndText, 'png', assets);

    // Assert
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const { width, height } = svgSize(svg);
    expect(pngSize(png)).toEqual({ width: Math.ceil(width * 2), height: Math.ceil(height * 2) });
    expect(pixelVariety(onlyText)).toBeGreaterThan(16);
  });

  it('given text in a font the CLI does not hold (CJK), when exported as SVG and PNG, then no request is made and no address is written', async () => {
    // Arrange
    const assets = packageDrawingAssets();
    const cjk = scene(text('1', '会议 notes'));

    // Act
    const svg = decoder.decode(await renderDrawing(cjk, 'svg', assets));
    const png = await renderDrawing(cjk, 'png', assets);

    // Assert
    expect(network).not.toHaveBeenCalled();
    expect(addressesIn(svg)).toEqual([]);
    expect(svg).toContain('会议 notes');
    expect(png.length).toBeGreaterThan(0);
  });

  it('given an embedded web page, when exported, then the page is not loaded but shown by its link, and nothing is fetched', async () => {
    // Arrange
    const assets = packageDrawingAssets();
    const page = element('embeddable', '1', { link: 'https://example.com/page' });

    // Act
    const svg = decoder.decode(await renderDrawing(scene(page), 'svg', assets));

    // Assert
    expect(network).not.toHaveBeenCalled();
    expect(svg).not.toMatch(/<iframe|<foreignObject/u);
    expect(svg).toContain('https://example.com/page');
  });
});

describe('renderDiagram (UC-27, FR-DG-07, UC-70)', () => {
  const FLOWCHART = 'flowchart LR\n  A[Start] --> B{Ready?}\n  B -->|yes| C[Done]\n';

  it('given a Mermaid diagram, when exported as SVG, then it is the SVG the app exports, light', async () => {
    // Act
    const drawn = await renderDiagram(FLOWCHART, 'svg', packageDrawingAssets());

    // Assert
    const app = renderMermaidImage(FLOWCHART, 'light');
    expect('svg' in app && 'image' in drawn ? decoder.decode(drawn.image) : null).toBe('svg' in app ? app.svg : '');
  });

  it('given a Mermaid diagram, when exported as PNG, then it is a PNG at twice the SVG size with the diagram drawn', async () => {
    // Arrange
    const app = renderMermaidImage(FLOWCHART, 'light');

    // Act
    const drawn = await renderDiagram(FLOWCHART, 'png', packageDrawingAssets());

    // Assert
    const png = 'image' in drawn ? drawn.image : new Uint8Array();
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const { width, height } = 'svg' in app ? app : { width: 0, height: 0 };
    expect(pngSize(png)).toEqual({ width: Math.ceil(width * 2), height: Math.ceil(height * 2) });
    expect(pixelVariety(png)).toBeGreaterThan(16);
  });

  it('given text that is no diagram, when exported, then it answers why, as the app shows it, and draws nothing', async () => {
    // Act
    const drawn = await renderDiagram('flowchart LR\n  A -->', 'png', packageDrawingAssets());

    // Assert
    const app = renderMermaidImage('flowchart LR\n  A -->', 'light');
    expect(drawn).toEqual({ error: 'error' in app ? app.error : '' });
  });

  it("given a diagram's SVG, when made ready for resvg, then its colors are the light theme's, written out, and its text is in the font given", () => {
    // Arrange
    const app = renderMermaidImage(FLOWCHART, 'light');

    // Act
    const ready = diagramForResvg('svg' in app ? app.svg : '', 'Liberation Sans', 'Cascadia Code');

    // Assert
    expect(ready).not.toContain('var(');
    expect(ready).toContain(`fill="${DIAGRAM_COLORS.light.fg}"`);
    expect(ready).toContain(`stroke="${DIAGRAM_COLORS.light.line}"`);
    expect(ready).toMatch(/font-family:'Liberation Sans'/u);
    expect(ready).not.toContain('system-ui');
  });
});
