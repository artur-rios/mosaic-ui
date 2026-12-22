import { useEffect, useId } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { IMAGE_FORMATS } from '../export/image-format';
import type { ImageExportProblem, ImageExportState, SavedImage } from '../stores/image-export-store';
import { describeAttachProblem } from './NotesScreen';

const SUBJECTS = { diagram: 'Export the diagram', drawing: 'Export the drawing' } as const;

/** Why the image was not saved. */
function describeExportProblem(problem: ImageExportProblem): string {
  switch (problem.kind) {
    case 'render':
      return 'The image could not be made. Try again.';
    case 'save':
      return 'The image could not be saved there. Choose another place.';
    case 'vault':
      return describeAttachProblem(problem.problem);
  }
}

/** Where the image was saved. */
function describeSaved(saved: SavedImage, savesBy: ImageExportState['savesBy']): string {
  if (saved.where === 'vault') {
    return `Saved to the vault as “${saved.path}”.`;
  }
  return savesBy === 'download' ? `Downloaded “${saved.name}”.` : `Saved “${saved.name}”.`;
}

/**
 * Exporting a diagram or a drawing (UC-27): the User picks PNG or SVG (step 1), then saves the image where they choose,
 * through the system's save dialog, or as a download on the web (steps 2 and 3), or into the vault, where it is an
 * attachment that syncs (AF-02). Once saved, it says where.
 */
export function ImageExport({ store }: { store: StoreApi<ImageExportState> }) {
  const request = useStore(store, (state) => state.request);
  const format = useStore(store, (state) => state.format);
  const busy = useStore(store, (state) => state.busy);
  const problem = useStore(store, (state) => state.problem);
  const saved = useStore(store, (state) => state.saved);
  const savesBy = useStore(store, (state) => state.savesBy);
  const canSaveToVault = useStore(store, (state) => state.canSaveToVault);
  const choose = useStore(store, (state) => state.choose);
  const saveAs = useStore(store, (state) => state.saveAs);
  const saveToVault = useStore(store, (state) => state.saveToVault);
  const cancel = useStore(store, (state) => state.cancel);
  const reset = useStore(store, (state) => state.reset);
  const id = useId();
  const open = request !== null;

  // What was said of an export belongs to the screen it was made on: it goes with it.
  useEffect(() => reset, [reset]);

  // Escape closes it, as it would a dialog of the system's.
  useEffect(() => {
    if (!open) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !store.getState().busy) {
        cancel();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [open, store, cancel]);

  if (request === null) {
    return saved === null ? null : (
      <p role="status" className="image-export-saved">
        {describeSaved(saved, savesBy)}
      </p>
    );
  }

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} className="shell-dialog image-export">
      <h2 id={`${id}-title`}>{SUBJECTS[request.subject]}</h2>
      <fieldset disabled={busy}>
        <legend>Format</legend>
        {IMAGE_FORMATS.map((each) => (
          <label key={each}>
            <input
              type="radio"
              name={`${id}-format`}
              value={each}
              checked={format === each}
              onChange={() => {
                choose(each);
              }}
            />
            {each.toUpperCase()}
          </label>
        ))}
      </fieldset>
      {busy ? <p role="status">Exporting…</p> : null}
      {problem === null ? null : (
        <p role="alert" className="field-error">
          {describeExportProblem(problem)}
        </p>
      )}
      <div className="shell-dialog-actions">
        <button type="button" onClick={cancel} disabled={busy}>
          Cancel
        </button>
        {canSaveToVault ? (
          <button type="button" onClick={() => void saveToVault()} disabled={busy}>
            Save to the vault
          </button>
        ) : null}
        {savesBy === null ? null : (
          <button type="button" onClick={() => void saveAs()} disabled={busy}>
            {savesBy === 'download' ? 'Download' : 'Save as…'}
          </button>
        )}
      </div>
    </div>
  );
}
