import { createRequire, isBuiltin } from 'node:module';
import { dirname, join } from 'node:path';
import * as nodeSea from 'node:sea';
import { compileFunction } from 'node:vm';

import { SEA_KEYS, type Renderer } from './drawing-assets';
import { DrawingExportUnavailableError, type SeaAssets } from './sea-assets';

// `mosaic drawing export`'s renderer (src/drawings/render.ts), loaded by that command alone (UC-27). It brings jsdom,
// Excalidraw and resvg, some 15 MB of code that every other command would otherwise parse at its start: so it is a
// bundle of its own (vite.drawing-export.config.ts), held by the executable as an asset and run from there when a
// drawing is exported. It is given Node.js's built-in modules and nothing else: a package it looks for is not found,
// as jsdom's optional canvas, so it runs the same on every machine.

/** A `require` of Node.js's built-in modules only. */
function builtinsOnly(filename: string): NodeJS.Require {
  const nodeRequire = createRequire(filename);
  const notFound = (id: string) =>
    Object.assign(new Error(`Cannot find module '${id}': the drawing renderer holds what it needs.`), {
      code: 'MODULE_NOT_FOUND',
    });
  const builtins = ((id: string): unknown => {
    if (!isBuiltin(id)) {
      throw notFound(id);
    }
    return nodeRequire(id);
  }) as NodeJS.Require;
  return Object.assign(builtins, {
    resolve: (id: string) => {
      if (!isBuiltin(id)) {
        throw notFound(id);
      }
      return id;
    },
    cache: nodeRequire.cache,
  });
}

/** The renderer the running executable holds: its drawings' and its Mermaid diagrams' images. */
export function loadRenderer(sea: SeaAssets = nodeSea): Renderer {
  if (!sea.isSea()) {
    throw new DrawingExportUnavailableError();
  }
  const code = new TextDecoder().decode(sea.getAsset(SEA_KEYS.renderer));
  const filename = join(dirname(process.execPath), SEA_KEYS.renderer);
  const module = { exports: {} as Partial<Renderer> };
  const run = compileFunction(code, ['exports', 'require', 'module', '__filename', '__dirname'], { filename }) as (
    ...args: [typeof module.exports, NodeJS.Require, typeof module, string, string]
  ) => void;
  run(module.exports, builtinsOnly(filename), module, filename, dirname(filename));
  const { renderDrawing, renderDiagram } = module.exports;
  if (renderDrawing === undefined || renderDiagram === undefined) {
    throw new DrawingExportUnavailableError();
  }
  return { renderDrawing, renderDiagram };
}
