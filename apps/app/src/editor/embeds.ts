import { embedKindOf, mediaTypeOf } from '@mosaic/core';

import { drawingPreview as previewDrawing } from '../drawings/drawing-preview';
import type { Theme } from '../theme/theme';
import { renderPdf as drawPdf, type ShownPdf } from './pdf-view';

// Images and PDFs inside notes (UC-23 step 3, FR-NO-16), in live preview and in read mode alike. Their bytes come from
// the vault only, and reach the web view as an address of those bytes in this page (`blob:`), never from anywhere else
// (NFR-19). An image, an SVG included, is an `img`, which shows it as a picture: an SVG's scripts, links and outside
// resources do nothing there. A drawing (UC-26) shows as an `img` of the SVG Excalidraw exports of it, in the theme's
// colors: inert in the same way, whatever the file holds.

/** Where an embed's bytes come from: the vault's files. */
export interface EmbedFiles {
  read(path: string): Promise<Uint8Array>;
}

export interface MountedEmbed {
  /** Settles once the file is shown, or found unreadable. */
  ready: Promise<void>;
  /** Takes the file away: its address is let go, a PDF stops drawing. */
  destroy(): void;
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export interface MountEmbedOptions {
  renderPdf?: (container: HTMLElement, bytes: Uint8Array) => ShownPdf;
  /** The theme a drawing is drawn in; light by default. */
  theme?: Theme;
  drawingPreview?: (bytes: Uint8Array, theme: Theme) => Promise<string>;
}

/**
 * Shows the vault's image, PDF or drawing at `path` in `host`, which it fills; other files are links, not shown here.
 */
export function mountEmbed(
  host: HTMLElement,
  path: string,
  files: EmbedFiles,
  { renderPdf = drawPdf, theme = 'light', drawingPreview = previewDrawing }: MountEmbedOptions = {},
): MountedEmbed {
  const kind = embedKindOf(path);
  const name = nameOf(path);
  let destroyed = false;
  /** Whether it was taken away: read each time, since that happens while it loads. */
  const gone = () => destroyed;
  let address: string | null = null;
  let pdf: ShownPdf | null = null;
  host.classList.add('note-embed-view');

  const ready = (async () => {
    let bytes: Uint8Array;
    try {
      bytes = await files.read(path);
    } catch {
      if (!gone()) {
        host.textContent = `“${name}” cannot be shown.`;
      }
      return;
    }
    if (gone()) {
      return;
    }
    if (kind === 'pdf') {
      const container = host.ownerDocument.createElement('div');
      container.className = 'note-embed-pdf';
      container.setAttribute('role', 'group');
      container.setAttribute('aria-label', name);
      host.replaceChildren(container);
      pdf = renderPdf(container, bytes);
      await pdf.ready;
      return;
    }
    const image = host.ownerDocument.createElement('img');
    if (kind === 'drawing') {
      let svg: string;
      try {
        svg = await drawingPreview(bytes, theme);
      } catch {
        // Not a drawing Mosaic can open (AF-02), or Excalidraw could not draw it.
        if (!gone()) {
          host.textContent = `“${name}” cannot be shown.`;
        }
        return;
      }
      if (gone()) {
        return;
      }
      address = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      image.className = 'note-embed-drawing';
      image.alt = `Drawing ${name}: open it to draw`;
    } else {
      address = URL.createObjectURL(new Blob([bytes.slice()], { type: mediaTypeOf(path) }));
      image.className = 'note-embed-image';
      image.alt = name;
    }
    image.src = address;
    host.replaceChildren(image);
  })();

  return {
    ready,
    destroy() {
      destroyed = true;
      pdf?.destroy();
      if (address !== null) {
        URL.revokeObjectURL(address);
        address = null;
      }
    },
  };
}
