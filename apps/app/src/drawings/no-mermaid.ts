// What the app gives Excalidraw for @excalidraw/mermaid-to-excalidraw (vite.config.ts aliases it here). Excalidraw
// imports that package, and Mermaid with it, when Mermaid-like text is pasted on the canvas or its text-to-diagram
// dialog opens: Mosaic keeps it out of the app (UC-26), so the dialog is off (`aiEnabled={false}`) and a paste of such
// text is pasted as text, Excalidraw's own answer when the conversion fails.

/** Refuses, as a failed conversion: Excalidraw then pastes the text as it is. */
export function parseMermaidToExcalidraw(): Promise<never> {
  return Promise.reject(new Error('Mosaic does not turn Mermaid into drawings.'));
}
