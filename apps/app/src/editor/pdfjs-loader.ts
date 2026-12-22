import * as pdfjs from 'pdfjs-dist';
import PdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker';

import type { PdfJs } from './pdf-view';

// pdf.js as the notes load it (UC-23): from the app's own build only (NFR-19). Its worker is a module of the build, made
// once and kept; the decoders of JPEG 2000 and JBIG2 images, WebAssembly the worker asks for, come from the build too,
// inlined in a module loaded only when a PDF needs them, so nothing is fetched and the page's rules on what it may
// connect to stay as they are. No script of a PDF runs (pdf.js runs none outside its viewer's sandbox, which is not
// loaded), no XFA form or annotation is drawn, fonts a PDF does not embed are the system's, and color profiles are not
// read (they would need the worker to fetch).

/** The WebAssembly decoders pdf.js asks for by name, inlined as data addresses. */
async function decoder(filename: string): Promise<Uint8Array> {
  const decoders = await import('./pdfjs-decoders');
  const address = decoders.DECODERS[filename];
  if (address === undefined) {
    throw new Error('pdf.js asked for data the app does not carry.');
  }
  const base64 = address.slice(address.indexOf(',') + 1);
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

/** pdf.js's binary data, answered from the build: its WebAssembly decoders, and no character maps or fonts. */
class BuiltInBinaryData {
  fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    if (kind !== 'wasmUrl') {
      return Promise.reject(new Error('pdf.js asked for data the app does not carry.'));
    }
    return decoder(filename);
  }
}

let worker: Worker | null = null;

/** pdf.js, its worker started on first use, opening documents from their bytes only. */
export function pdfJs(): PdfJs {
  worker ??= new PdfWorker();
  pdfjs.GlobalWorkerOptions.workerPort = worker;
  return {
    getDocument: ({ data }) =>
      pdfjs.getDocument({
        data,
        useWorkerFetch: false,
        BinaryDataFactory: BuiltInBinaryData,
        enableXfa: false,
        isOffscreenCanvasSupported: true,
      }) as unknown as ReturnType<PdfJs['getDocument']>,
  };
}
