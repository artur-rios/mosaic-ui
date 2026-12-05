import type { WritingMode } from '@mosaic/core';
import { useEffect, useId } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { NotesState } from '../stores/notes-store';

const MODES: readonly { mode: WritingMode; label: string; description: string }[] = [
  {
    mode: 'live-preview',
    label: 'Live preview',
    description: 'Formatting shows as you type; the Markdown shows on the line you are writing.',
  },
  {
    mode: 'edit',
    label: 'Edit mode, with a switch to read mode',
    description: 'The Markdown shows as typed; Read, or Ctrl+E, shows the note rendered.',
  },
];

/**
 * This device's settings (UC-19 step 4): how notes open for writing, live preview or edit mode, and whether the
 * formatting toolbar shows (FR-NO-07). They are kept on this device only and never synced.
 */
export function SettingsScreen({ notes }: { notes: StoreApi<NotesState> }) {
  const available = useStore(notes, (state) => state.available);
  const writing = useStore(notes, (state) => state.writing);
  const loadWriting = useStore(notes, (state) => state.loadWriting);
  const setWriting = useStore(notes, (state) => state.setWriting);
  const id = useId();

  useEffect(() => {
    void loadWriting();
  }, [loadWriting]);

  return (
    <section aria-labelledby={`${id}-heading`}>
      <h1 id={`${id}-heading`}>Settings</h1>
      <h2>Writing notes</h2>
      {available ? (
        <>
          <p>These settings stay on this device: your other devices keep their own.</p>
          <fieldset>
            <legend>Writing mode</legend>
            {MODES.map(({ mode, label, description }) => (
              <div key={mode} className="field">
                <label>
                  <input
                    type="radio"
                    name={`${id}-mode`}
                    value={mode}
                    checked={writing.mode === mode}
                    aria-describedby={`${id}-${mode}`}
                    onChange={() => void setWriting({ mode })}
                  />
                  {label}
                </label>
                <p id={`${id}-${mode}`} className="field-hint">
                  {description}
                </p>
              </div>
            ))}
          </fieldset>
          <label>
            <input
              type="checkbox"
              checked={writing.toolbar}
              onChange={(event) => void setWriting({ toolbar: event.target.checked })}
            />
            Show the formatting toolbar
          </label>
        </>
      ) : (
        <p>Writing settings need a vault: sign in to a server and create or unlock it.</p>
      )}
    </section>
  );
}
