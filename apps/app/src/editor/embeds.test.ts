import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mountEmbed, type EmbedFiles } from './embeds';
import type { ShownPdf } from './pdf-view';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

let made: Blob[];
let revoked: string[];

beforeEach(() => {
  made = [];
  revoked = [];
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: (blob: Blob) => {
      made.push(blob);
      return `blob:mosaic/${String(made.length)}`;
    },
    revokeObjectURL: (url: string) => {
      revoked.push(url);
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function files(bytes: Uint8Array) {
  const read = vi.fn<(path: string) => Promise<Uint8Array>>(() => Promise.resolve(bytes));
  const vault: EmbedFiles = { read };
  return { vault, read };
}

function element(): HTMLElement {
  const host = document.createElement('span');
  document.body.append(host);
  return host;
}

describe('mountEmbed (UC-23 step 3)', () => {
  it('given an image of the vault, when shown, then it is an image from an address of its bytes in this page only, named by its file', async () => {
    // Arrange
    const { vault, read } = files(PNG);
    const host = element();

    // Act
    const shown = mountEmbed(host, 'attachments/photo.png', vault);
    await shown.ready;

    // Assert
    expect(read).toHaveBeenCalledWith('attachments/photo.png');
    const image = host.querySelector('img');
    expect(image?.getAttribute('src')).toBe('blob:mosaic/1');
    expect(image?.getAttribute('alt')).toBe('photo.png');
    expect(made[0]?.type).toBe('image/png');
    const blob = made[0];
    if (blob === undefined) {
      throw new Error('no blob');
    }
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(PNG);
  });

  it('given an SVG of the vault, when shown, then it is an image, never markup in the page, so its scripts cannot run', async () => {
    // Arrange
    const host = element();

    // Act
    const shown = mountEmbed(host, 'diagram.svg', files(SVG).vault);
    await shown.ready;

    // Assert
    expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:mosaic/1');
    expect(made[0]?.type).toBe('image/svg+xml');
    expect(host.querySelector('svg')).toBeNull();
    expect(host.querySelector('script')).toBeNull();
    expect(host.innerHTML).not.toContain('alert');
  });

  it('given an image shown, when taken away, then its address is let go', async () => {
    // Arrange
    const shown = mountEmbed(element(), 'photo.png', files(PNG).vault);
    await shown.ready;

    // Act
    shown.destroy();

    // Assert
    expect(revoked).toEqual(['blob:mosaic/1']);
  });

  it('given an image taken away before its bytes were read, when they are, then no address is made', async () => {
    // Arrange
    const host = element();

    // Act
    const shown = mountEmbed(host, 'photo.png', files(PNG).vault);
    shown.destroy();
    await shown.ready;

    // Assert
    expect(made).toEqual([]);
    expect(host.querySelector('img')).toBeNull();
  });

  it('given a PDF of the vault, when shown, then its bytes are drawn by the PDF view, which is let go with it', async () => {
    // Arrange
    const host = element();
    const destroy = vi.fn();
    const renderPdf = vi.fn((): ShownPdf => ({ ready: Promise.resolve(), destroy }));

    // Act
    const shown = mountEmbed(host, 'attachments/paper.pdf', files(PNG).vault, { renderPdf });
    await shown.ready;
    shown.destroy();

    // Assert
    expect(renderPdf).toHaveBeenCalledWith(host.querySelector('.note-embed-pdf'), PNG);
    expect(host.querySelector('.note-embed-pdf')?.getAttribute('aria-label')).toBe('paper.pdf');
    expect(destroy).toHaveBeenCalled();
  });

  it('given a file that cannot be read, when shown, then it says so without its bytes', async () => {
    // Arrange
    const host = element();
    const vault = { read: () => Promise.reject(new Error('gone')) };

    // Act
    const shown = mountEmbed(host, 'attachments/photo.png', vault);
    await shown.ready;

    // Assert
    expect(host.textContent).toBe('“photo.png” cannot be shown.');
  });
});

describe('mountEmbed drawings (UC-26 step 3, FR-DG-06)', () => {
  const DRAWING = new TextEncoder().encode(JSON.stringify({ type: 'excalidraw', elements: [{ type: 'rectangle' }] }));

  it('given a drawing of the vault, when shown, then it is an image of its SVG preview in the theme, from an address in this page, and opens the canvas', async () => {
    // Arrange
    const { vault } = files(DRAWING);
    const host = element();
    const drawingPreview = vi.fn(() => Promise.resolve('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));

    // Act
    const shown = mountEmbed(host, 'Sketches/Plan.excalidraw', vault, { theme: 'dark', drawingPreview });
    await shown.ready;

    // Assert
    expect(drawingPreview).toHaveBeenCalledWith(DRAWING, 'dark');
    const image = host.querySelector('img');
    expect(image?.className).toBe('note-embed-drawing');
    expect(image?.getAttribute('src')).toBe('blob:mosaic/1');
    expect(image?.getAttribute('alt')).toBe('Drawing Plan.excalidraw: open it to draw');
    expect(made[0]?.type).toBe('image/svg+xml');
    expect(await made[0]?.text()).toBe('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    shown.destroy();
    expect(revoked).toEqual(['blob:mosaic/1']);
  });

  it('given no theme, when a drawing is shown, then it is drawn in the light one', async () => {
    // Arrange
    const { vault } = files(DRAWING);
    const drawingPreview = vi.fn(() => Promise.resolve('<svg></svg>'));

    // Act
    await mountEmbed(element(), 'Plan.excalidraw', vault, { drawingPreview }).ready;

    // Assert
    expect(drawingPreview).toHaveBeenCalledWith(DRAWING, 'light');
  });

  it('given a drawing that is not valid, when shown, then it says it cannot be shown, and no image is made (AF-02)', async () => {
    // Arrange
    const { vault } = files(new TextEncoder().encode('not a drawing'));
    const host = element();
    const drawingPreview = vi.fn(() => Promise.reject(new Error('invalid')));

    // Act
    await mountEmbed(host, 'Plan.excalidraw', vault, { drawingPreview }).ready;

    // Assert
    expect(host.textContent).toBe('“Plan.excalidraw” cannot be shown.');
    expect(made).toEqual([]);
  });

  it('given a drawing taken away while it is drawn, when the drawing is ready, then nothing is shown', async () => {
    // Arrange
    const { vault } = files(DRAWING);
    const host = element();
    let finish: (svg: string) => void = () => undefined;
    const drawingPreview = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const shown = mountEmbed(host, 'Plan.excalidraw', vault, { drawingPreview });
    await vi.waitFor(() => {
      expect(drawingPreview).toHaveBeenCalled();
    });

    // Act
    shown.destroy();
    finish('<svg></svg>');
    await shown.ready;

    // Assert
    expect(host.querySelector('img')).toBeNull();
    expect(made).toEqual([]);
  });
});
