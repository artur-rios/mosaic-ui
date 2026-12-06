import { describe, expect, it } from 'vitest';

import { parseMermaidToExcalidraw } from './no-mermaid';

describe('parseMermaidToExcalidraw (Mosaic keeps Mermaid out of drawings)', () => {
  it('given Mermaid pasted on the canvas, when Excalidraw asks for it to be converted, then it fails, so the text is pasted as it is', async () => {
    // Act
    const converted = parseMermaidToExcalidraw();

    // Assert
    await expect(converted).rejects.toThrow('Mosaic does not turn Mermaid into drawings.');
  });
});
