// @vitest-environment node
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { parseMermaidToExcalidraw } from './no-mermaid';

/** The stand-in package that takes the real one's place in node_modules (apps/app/stubs). */
const stubFolder = realpathSync(fileURLToPath(new URL('../../stubs/no-mermaid-to-excalidraw/', import.meta.url)));
const excalidrawManifest = fileURLToPath(
  new URL('../../../../node_modules/@excalidraw/excalidraw/package.json', import.meta.url),
);

function manifest(path: string): { version: string; dependencies?: Record<string, string> } {
  return JSON.parse(readFileSync(path, 'utf8')) as { version: string; dependencies?: Record<string, string> };
}

describe('parseMermaidToExcalidraw (Mosaic keeps Mermaid out of drawings)', () => {
  it('given Mermaid pasted on the canvas, when Excalidraw asks for it to be converted, then it fails, so the text is pasted as it is', async () => {
    // Act
    const converted = parseMermaidToExcalidraw();

    // Assert
    await expect(converted).rejects.toThrow('Mosaic does not turn Mermaid into drawings.');
  });
});

describe('the stand-in package for @excalidraw/mermaid-to-excalidraw', () => {
  it('given the installed packages, when Excalidraw resolves its Mermaid conversion, then it gets the stand-in, not the real package', () => {
    // Act
    const resolved = createRequire(excalidrawManifest).resolve('@excalidraw/mermaid-to-excalidraw/package.json');

    // Assert
    expect(realpathSync(resolved)).toBe(`${stubFolder}/package.json`);
  });

  it('given the version Excalidraw asks for, when it is compared with the stand-in, then they are the same, or npm would install the real package beside it', () => {
    // Arrange
    const asked = manifest(excalidrawManifest).dependencies?.['@excalidraw/mermaid-to-excalidraw'];

    // Act
    const stub = manifest(`${stubFolder}/package.json`).version;

    // Assert
    expect(stub).toBe(asked);
  });

  it('given Mermaid to convert, when the stand-in is asked, then it fails as the app build does', async () => {
    // Arrange
    const stub = (await import(pathToFileURL(`${stubFolder}/index.js`).href)) as {
      parseMermaidToExcalidraw: () => Promise<never>;
    };

    // Act
    const converted = stub.parseMermaidToExcalidraw();

    // Assert
    await expect(converted).rejects.toThrow('Mosaic does not turn Mermaid into drawings.');
  });
});
