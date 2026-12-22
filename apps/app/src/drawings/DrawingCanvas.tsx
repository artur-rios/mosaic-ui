import { Excalidraw, hashElementsVersion, MainMenu, serializeAsJSON } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import { DRAWING_SOURCE, type DrawingScene } from '@mosaic/core';
import { useMemo, useRef } from 'react';

import type { Theme } from '../theme/theme';
import './drawing-canvas.css';
import { serveExcalidrawAssetsFromApp } from './excalidraw-assets';

// The canvas (UC-26 step 2, FR-DG-05): Excalidraw, pinned, loaded with the first drawing opened and never with the app
// (../screens/DrawingScreen.tsx loads this module lazily). Everything in it that reaches outside the app is off
// (NFR-19): text-to-diagram and Mermaid (`aiEnabled`, and the package aliased away in vite.config.ts), embedded web
// pages (`validateEmbeddable`), loading or exporting files, the libraries' site, collaboration, Excalidraw+ and its
// socials (its own menu is replaced with one that holds none). Its fonts come from the app (./excalidraw-assets.ts),
// and it follows the app's theme.

serveExcalidrawAssetsFromApp();

export interface DrawingCanvasProps {
  scene: DrawingScene;
  theme: Theme;
  /** The drawing's name, which Excalidraw shows and names images after. */
  name: string;
  /** The drawing changed: `serialize` answers its file, as Excalidraw writes it. */
  onChange: (serialize: () => string) => void;
}

/** Excalidraw's own types name packages the published one does not ship: what Mosaic calls is typed here. */
type Serialize = (elements: unknown, appState: unknown, files: unknown, type: 'local') => string;
type SceneVersion = (elements: readonly unknown[]) => number;

const serialize = serializeAsJSON as unknown as Serialize;
const sceneVersion = hashElementsVersion as unknown as SceneVersion;

/** Excalidraw's file, naming Mosaic as its source rather than the address of the page that saved it. */
function withMosaicSource(json: string): string {
  return JSON.stringify({ ...(JSON.parse(json) as Record<string, unknown>), source: DRAWING_SOURCE }, null, 2);
}

/** What a change worth saving changes: an element (its version), the background, or the images. */
function keyOf(elements: readonly unknown[], appState: { viewBackgroundColor?: unknown }, files: object): string {
  return `${String(sceneVersion(elements))}\n${String(appState.viewBackgroundColor)}\n${Object.keys(files).join(',')}`;
}

const UI_OPTIONS = {
  canvasActions: {
    loadScene: false,
    export: false,
    saveAsImage: false,
    saveToActiveFile: false,
    toggleTheme: false,
    changeViewBackgroundColor: true,
    clearCanvas: true,
  },
} as const;

export default function DrawingCanvas({ scene, theme, name, onChange }: DrawingCanvasProps) {
  /** What the scene last reported was: the first report is the scene as it opened. */
  const last = useRef<string | null>(null);
  const initialData = useMemo(() => ({ ...scene, scrollToContent: true }), [scene]);
  return (
    <div className="drawing-canvas">
      <Excalidraw
        initialData={initialData as never}
        theme={theme}
        name={name}
        langCode="en"
        aiEnabled={false}
        validateEmbeddable={false}
        UIOptions={UI_OPTIONS}
        onChange={(elements: readonly unknown[], appState: { viewBackgroundColor?: unknown }, files: object) => {
          const key = keyOf(elements, appState, files);
          if (last.current === null || key === last.current) {
            last.current = key;
            return;
          }
          last.current = key;
          onChange(() => withMosaicSource(serialize(elements, appState, files, 'local')));
        }}
      >
        <MainMenu>
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
    </div>
  );
}
