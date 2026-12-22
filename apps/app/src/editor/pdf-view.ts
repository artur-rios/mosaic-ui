// PDFs inside notes (UC-23 step 3, FR-NO-16), drawn by pdf.js onto canvases: the web views Mosaic runs in do not all
// show a PDF themselves (WebKitGTK on Linux and Android's WebView do not), and a canvas is the same everywhere. pdf.js
// is loaded only when a note shows a PDF, from the app's own build (NFR-19): it runs no script of the PDF, renders no
// form or annotation, and reads nothing but the bytes given (./pdfjs-loader.ts).

/** What a PDF's page answers: its size at a scale, and drawing it onto a canvas. */
export interface PdfPage {
  getViewport(options: { scale: number }): { width: number; height: number };
  render(options: { canvas: HTMLCanvasElement; viewport: { width: number; height: number } }): {
    promise: Promise<unknown>;
    cancel(): void;
  };
}

export interface PdfDocument {
  numPages: number;
  getPage(number: number): Promise<PdfPage>;
}

/** The part of pdf.js the notes use. */
export interface PdfJs {
  getDocument(source: { data: Uint8Array }): { promise: Promise<PdfDocument>; destroy(): Promise<void> };
}

export interface ShownPdf {
  /** Settles once the document is read and its pages laid out, or it was found unreadable. */
  ready: Promise<void>;
  /** Stops drawing and lets the document go. */
  destroy(): void;
}

/** The width pages are drawn at when the container has none yet (it is not laid out). */
const FALLBACK_WIDTH = 640;

async function loadPdfJs(): Promise<PdfJs> {
  return (await import('./pdfjs-loader')).pdfJs();
}

/**
 * Shows the PDF `bytes` in `container`: one canvas per page, as wide as the container, each drawn when it comes into
 * sight (all of them where the web view cannot tell). Unreadable bytes say so.
 */
export function renderPdf(container: HTMLElement, bytes: Uint8Array, load: () => Promise<PdfJs> = loadPdfJs): ShownPdf {
  let destroyed = false;
  /** Whether it was taken away: read each time, since that happens while it loads. */
  const gone = () => destroyed;
  let task: ReturnType<PdfJs['getDocument']> | null = null;
  let observer: IntersectionObserver | null = null;
  const drawing = new Set<{ cancel(): void }>();

  const draw = async (document: PdfDocument, number: number, canvas: HTMLCanvasElement) => {
    const page = await document.getPage(number);
    if (gone()) {
      return;
    }
    const width = container.clientWidth > 0 ? container.clientWidth : FALLBACK_WIDTH;
    const ratio = globalThis.devicePixelRatio > 0 ? globalThis.devicePixelRatio : 1;
    const viewport = page.getViewport({ scale: (width / page.getViewport({ scale: 1 }).width) * ratio });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const rendering = page.render({ canvas, viewport });
    drawing.add(rendering);
    await rendering.promise.finally(() => drawing.delete(rendering));
  };

  const ready = (async () => {
    try {
      const pdfjs = await load();
      if (gone()) {
        return;
      }
      // pdf.js takes the bytes it is given to its worker: the note's copy stays.
      task = pdfjs.getDocument({ data: bytes.slice() });
      const document = await task.promise;
      if (gone()) {
        return;
      }
      const pages: HTMLCanvasElement[] = [];
      for (let number = 1; number <= document.numPages; number++) {
        const canvas = container.ownerDocument.createElement('canvas');
        canvas.className = 'note-pdf-page';
        canvas.dataset.page = String(number);
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', `Page ${String(number)} of ${String(document.numPages)}`);
        pages.push(canvas);
      }
      container.replaceChildren(...pages);
      if (typeof IntersectionObserver === 'undefined') {
        for (const [index, canvas] of pages.entries()) {
          await draw(document, index + 1, canvas);
        }
        return;
      }
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              observer?.unobserve(entry.target);
              const canvas = entry.target as HTMLCanvasElement;
              void draw(document, Number(canvas.dataset.page), canvas).catch(() => undefined);
            }
          }
        },
        { rootMargin: '200px' },
      );
      for (const canvas of pages) {
        observer.observe(canvas);
      }
    } catch {
      if (!gone()) {
        container.textContent = 'This PDF cannot be shown.';
      }
    }
  })();

  return {
    ready,
    destroy() {
      destroyed = true;
      observer?.disconnect();
      for (const rendering of drawing) {
        rendering.cancel();
      }
      void task?.destroy().catch(() => undefined);
    },
  };
}
