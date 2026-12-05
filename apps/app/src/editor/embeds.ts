import { embedKindOf, mediaTypeOf } from '@mosaic/core';

import { renderPdf as drawPdf, type ShownPdf } from './pdf-view';

// Images and PDFs inside notes (UC-23 step 3, FR-NO-16), in live preview and in read mode alike. Their bytes come from
// the vault only, and reach the web view as an address of those bytes in this page (`blob:`), never from anywhere else
// (NFR-19). An image, an SVG included, is an `img`, which shows it as a picture: an SVG's scripts, links and outside
// resources do nothing there.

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

/** Shows the vault's image or PDF at `path` in `host`, which it fills; other files are links, not shown here. */
export function mountEmbed(
  host: HTMLElement,
  path: string,
  files: EmbedFiles,
  { renderPdf = drawPdf }: { renderPdf?: (container: HTMLElement, bytes: Uint8Array) => ShownPdf } = {},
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
    address = URL.createObjectURL(new Blob([bytes.slice()], { type: mediaTypeOf(path) }));
    const image = host.ownerDocument.createElement('img');
    image.className = 'note-embed-image';
    image.alt = name;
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
