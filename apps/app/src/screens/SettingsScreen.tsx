import type { WritingMode } from '@mosaic/core';
import { useEffect, useId, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { NotesState } from '../stores/notes-store';
import { describeProblem } from './NotesScreen';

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
 * This device's attachments folder (UC-23 step 2): where files added to notes go, from the vault's top. Kept on this
 * device, like the writing settings.
 */
function AttachmentsFolder({ notes }: { notes: StoreApi<NotesState> }) {
  const folder = useStore(notes, (state) => state.attachmentsFolder);
  const problem = useStore(notes, (state) => state.attachmentsFolderProblem);
  const choose = useStore(notes, (state) => state.chooseAttachmentsFolder);
  const [typed, setTyped] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const id = useId();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setSaved(null);
        void choose(typed ?? folder).then(() => {
          const now = notes.getState();
          if (now.attachmentsFolderProblem === null) {
            setTyped(null);
            setSaved(now.attachmentsFolder);
          }
        });
      }}
    >
      <div className="field">
        <label htmlFor={`${id}-folder`}>Attachments folder</label>
        <input
          id={`${id}-folder`}
          type="text"
          value={typed ?? folder}
          aria-describedby={`${id}-hint`}
          onChange={(event) => {
            setTyped(event.target.value);
          }}
        />
        <p id={`${id}-hint`} className="field-hint">
          Where files added to notes go, from the top of the vault. Leave it empty for the top itself.
        </p>
      </div>
      <button type="submit">Save the folder</button>
      {problem === null ? null : (
        <p role="alert" className="field-error">
          {describeProblem(problem)}
        </p>
      )}
      {saved === null ? null : (
        <p role="status">
          {saved === ''
            ? 'Files added to notes now go to the top of the vault.'
            : `Files added to notes now go to “${saved}”.`}
        </p>
      )}
    </form>
  );
}

/**
 * This device's settings (UC-19 step 4): how notes open for writing, live preview or edit mode, and whether the
 * formatting toolbar shows (FR-NO-07), and where files added to notes go (UC-23). They are kept on this device only and
 * never synced.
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
          <AttachmentsFolder notes={notes} />
        </>
      ) : (
        <p>Writing settings need a vault: sign in to a server and create or unlock it.</p>
      )}
    </section>
  );
}
