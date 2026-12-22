// What the CLI's bundle gives Excalidraw for @excalidraw/mermaid-to-excalidraw (vite.config.ts aliases it here), as the
// app does (apps/app/src/drawings/no-mermaid.ts): Excalidraw imports it when Mermaid-like text is pasted on its canvas,
// which an export never does, and Mosaic keeps Mermaid out of its builds (UC-26).

/** Refuses, as a failed conversion. */
export function parseMermaidToExcalidraw(): Promise<never> {
  return Promise.reject(new Error('Mosaic does not turn Mermaid into drawings.'));
}
