import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { DrawingScene } from '@mosaic/core';

import type { DrawingCanvasProps } from '../drawings/DrawingCanvas';
import { exportDrawing } from '../drawings/drawing-export';
import type { ImageFormat } from '../export/image-format';
import type { DrawingNotice, DrawingState } from '../stores/drawing-store';
import type { ImageExportState } from '../stores/image-export-store';
import type { Theme } from '../theme/theme';
import { ImageExport } from './ImageExport';
import { describeConflictCopy, describeSaveFailure } from './NotesScreen';

// Excalidraw loads with the first drawing opened, never with the app: its code, its styles and its fonts are a chunk of
// their own.
const ExcalidrawCanvas = lazy(() => import('../drawings/DrawingCanvas'));

const SAVING = { saved: 'Saved.', unsaved: 'Not saved yet.', saving: 'Saving…' } as const;

/** Where the drawing's saving stands, and why it failed. */
function describeDrawingSaving(state: Pick<DrawingState, 'saving' | 'failure'>): string {
  if (state.saving !== 'failed') {
    return SAVING[state.saving];
  }
  return `Not saved: ${describeSaveFailure(state.failure ?? 'unknown')}. The drawing stays here, and is saved at your next change.`;
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1).replace(/\.excalidraw$/iu, '');
}

/** What happened to another device's change to the open drawing. */
function describeNotice(notice: DrawingNotice): string {
  switch (notice.kind) {
    case 'updated':
      return `${notice.by} changed this drawing: it shows their change.`;
    case 'conflict-copy':
      return `${notice.by} changed this drawing too: yours is kept, and theirs is saved as “${nameOf(notice.copy)}”.`;
    case 'came-back':
      return `${notice.by} moved this drawing to the Trash: what you drew brought it back.`;
    case 'kept':
      return `This drawing came back: you changed it after it was deleted${notice.by === null ? '' : ` on ${notice.by}`}.`;
  }
}

const PROBLEMS = {
  invalid: 'Mosaic cannot open this drawing: it is not a valid Excalidraw file. It is left as it is.',
  missing: 'This drawing is not in the vault.',
  failed: 'The drawing cannot be opened right now.',
  trashed: 'This drawing was moved to the Trash.',
} as const;

/**
 * A drawing open in the canvas, full screen (UC-26 step 2, FR-DG-05): Excalidraw in the app's theme, saved a pause
 * after drawing stops, when the page is hidden or left and when it closes; Close goes back to where the User was. A file
 * that is not a valid drawing is refused and left as it is (AF-02). Export saves the drawing as drawn as a PNG or an SVG
 * (UC-27, FR-DG-08), Excalidraw's own export being off in the canvas.
 */
export function DrawingScreen({
  store,
  path,
  theme,
  onClose,
  onOpenDrawing,
  canvas: Canvas = ExcalidrawCanvas,
  exports,
  exportImage = exportDrawing,
}: {
  store: StoreApi<DrawingState>;
  /** The drawing's vault path; null when none was named. */
  path: string | null;
  theme: Theme;
  /** Goes back to where the drawing was opened from. */
  onClose: () => void;
  /** Opens another drawing in the canvas: a conflict copy of this one (UC-16 AF-01); without it, none is offered. */
  onOpenDrawing?: (path: string) => void;
  /** The canvas: Excalidraw's, loaded lazily. */
  canvas?: ComponentType<DrawingCanvasProps>;
  /** Exporting the drawing as an image (UC-27); without it, no export is offered. */
  exports?: StoreApi<ImageExportState>;
  /** Draws a scene as an image: Excalidraw's export. */
  exportImage?: (scene: DrawingScene, theme: Theme, format: ImageFormat) => Promise<Uint8Array>;
}) {
  const status = useStore(store, (state) => state.status);
  const name = useStore(store, (state) => state.name);
  const scene = useStore(store, (state) => state.scene);
  const sceneSeq = useStore(store, (state) => state.sceneSeq);
  const saving = useStore(store, (state) => state.saving);
  const failure = useStore(store, (state) => state.failure);
  const notice = useStore(store, (state) => state.notice);
  const open = useStore(store, (state) => state.open);
  const change = useStore(store, (state) => state.change);
  const flush = useStore(store, (state) => state.flush);
  const close = useStore(store, (state) => state.close);
  const discard = useStore(store, (state) => state.discard);
  const current = useStore(store, (state) => state.current);
  const trash = useStore(store, (state) => state.trash);
  const trashedBy = useStore(store, (state) => state.trashedBy);
  const trashProblem = useStore(store, (state) => state.trashProblem);
  const copies = useStore(store, (state) => state.copies);
  const deleteCopy = useStore(store, (state) => state.deleteCopy);

  useEffect(() => {
    if (path !== null) {
      void open(path);
    }
  }, [path, open]);

  // What was drawn is saved when the page is hidden or left, and when the screen goes.
  useEffect(() => {
    const save = () => void flush();
    const hidden = () => {
      if (document.visibilityState === 'hidden') {
        save();
      }
    };
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', hidden);
      save();
    };
  }, [flush]);

  const problem =
    status === 'trashed' && trashedBy !== null
      ? `${trashedBy} moved this drawing to the Trash.`
      : path === null
        ? PROBLEMS.missing
        : status in PROBLEMS
          ? PROBLEMS[status as keyof typeof PROBLEMS]
          : null;
  const shownName = name === '' && path !== null ? nameOf(path) : name;

  return (
    <section aria-label={`Drawing ${shownName}`} className="drawing-screen">
      <header className="drawing-bar">
        <h1>{shownName}</h1>
        {problem === null && status === 'ready' ? (
          <p role="status" className={saving === 'failed' ? 'field-error' : 'drawing-saving'}>
            {describeDrawingSaving({ saving, failure })}
          </p>
        ) : null}
        {notice === null ? null : (
          <p aria-live="polite" className="drawing-notice">
            {describeNotice(notice)}
          </p>
        )}
        <div className="drawing-actions">
          {exports !== undefined && problem === null && status === 'ready' && path !== null ? (
            <button
              type="button"
              aria-label="Export the drawing"
              onClick={() => {
                // The drawing as drawn now, saved or not yet, in the theme the canvas shows (UC-27 step 1).
                const drawn = current();
                if (drawn === null) {
                  return;
                }
                exports.getState().start({
                  subject: 'drawing',
                  name: shownName,
                  from: path,
                  render: (format) => exportImage(drawn, theme, format),
                });
              }}
            >
              Export
            </button>
          ) : null}
          {problem === null && status === 'ready' ? (
            <button
              type="button"
              className="button-danger"
              aria-label="Delete the drawing"
              title="Move this drawing to the Trash"
              onClick={() => {
                // No confirmation: the Trash is the undo (UC-50).
                void trash().then((trashed) => {
                  if (trashed) {
                    onClose();
                  }
                });
              }}
            >
              Delete
            </button>
          ) : null}
          {saving === 'failed' ? (
            <button
              type="button"
              onClick={() => {
                discard();
                onClose();
              }}
            >
              Close without saving
            </button>
          ) : null}
          <button
            type="button"
            aria-label="Close the drawing"
            onClick={() => {
              if (problem !== null) {
                onClose();
                return;
              }
              void close().then((closed) => {
                if (closed) {
                  onClose();
                }
              });
            }}
          >
            Close
          </button>
        </div>
      </header>
      {problem !== null || status !== 'ready' || copies.length === 0 ? null : (
        // The drawing's conflict copies (UC-16 AF-01): each opens in the canvas as the ordinary drawing it is, to compare
        // and redraw, and goes to the Trash once resolved.
        <section aria-label="Conflict copies" className="drawing-conflicts notes-conflicts">
          <ul>
            {copies.map((copy) => (
              <li key={copy.path}>
                <span>{describeConflictCopy(copy)}</span>
                {onOpenDrawing === undefined ? null : (
                  <button
                    type="button"
                    onClick={() => {
                      void flush().then(() => {
                        onOpenDrawing(copy.path);
                      });
                    }}
                  >
                    Open the copy
                  </button>
                )}
                <button
                  type="button"
                  className="button-quiet"
                  title="Move this copy to the Trash"
                  onClick={() => {
                    void deleteCopy(copy.path);
                  }}
                >
                  Delete the copy
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {exports === undefined ? null : <ImageExport store={exports} />}
      {trashProblem === null || problem !== null ? null : (
        <p role="alert" className="field-error">
          {`Not moved to the Trash: ${describeSaveFailure(trashProblem)}. The drawing stays here.`}
        </p>
      )}
      {problem !== null ? (
        <p role="alert" className="drawing-problem">
          {problem}
        </p>
      ) : status === 'ready' && scene !== null ? (
        <Suspense fallback={<p className="drawing-loading">Loading the canvas…</p>}>
          <Canvas key={sceneSeq} scene={scene} theme={theme} name={shownName} onChange={change} />
        </Suspense>
      ) : (
        <p className="drawing-loading">Opening the drawing…</p>
      )}
    </section>
  );
}
