// Mosaic's stand-in for @excalidraw/mermaid-to-excalidraw (UC-26). It is a workspace of the same name and of the
// version Excalidraw asks for, so npm links it where Excalidraw's dependency goes, and never installs the real package
// or Mermaid with it. The app's build aliases the package to src/drawings/no-mermaid.ts, which answers the same: this
// file is what anything else that resolves it gets.

/** Refuses, as a failed conversion: Excalidraw then pastes the text as it is. */
export function parseMermaidToExcalidraw() {
  return Promise.reject(new Error('Mosaic does not turn Mermaid into drawings.'));
}
