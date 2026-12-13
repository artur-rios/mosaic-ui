import type { WritingMode } from '@mosaic/core';
import { useEffect, useId, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { NotesState } from '../stores/notes-store';
import type { IndexRebuild, VaultScanState } from '../stores/vault-scan-store';
import type { WhereKeptState } from '../stores/where-kept-store';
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
 * Where this device keeps the data (UC-54 AF-04): the answer to the first-open question, and the vault folder. Changing
 * it is moving the vault (UC-55), which comes later: offered, not yet available.
 */
function WhereKept({ store }: { store: StoreApi<WhereKeptState> }) {
  const keeping = useStore(store, (state) => state.keeping);
  const platform = useStore(store, (state) => state.platform);
  const vaultFolder = useStore(store, (state) => state.vaultFolder);
  const load = useStore(store, (state) => state.load);
  const id = useId();

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>Where the data is kept</h2>
      <dl>
        <dt>Kept</dt>
        <dd>
          {keeping === null
            ? 'Nowhere yet: no server is configured.'
            : keeping.kind === 'device'
              ? platform === 'web'
                ? 'On this device only, in this browser: it does not sync.'
                : 'On this device only: it does not sync.'
              : `Through the Mosaic server at ${keeping.url}`}
        </dd>
        <dt>Vault folder</dt>
        <dd>{platform === 'web' ? "This browser's storage" : (vaultFolder ?? '…')}</dd>
      </dl>
      <button type="button" disabled aria-describedby={`${id}-later`}>
        Change where the data is kept
      </button>
      <p id={`${id}-later`} className="field-hint">
        Moving the vault to another way of keeping it comes later.
      </p>
    </section>
  );
}

function files(count: number): string {
  return count === 1 ? '1 file' : `${String(count)} files`;
}

function rebuildText(rebuild: IndexRebuild): string | null {
  switch (rebuild.status) {
    case 'idle':
      return null;
    case 'running':
      return rebuild.total === 0
        ? 'Rebuilding the index…'
        : `Rebuilding the index… ${String(rebuild.done)} of ${files(rebuild.total)}`;
    case 'done':
      return rebuild.files === null
        ? 'Index rebuilt.'
        : `Index rebuilt from ${files(rebuild.files)}.${
            rebuild.unreadable === 0
              ? ''
              : ` ${files(rebuild.unreadable)} could not be read: the sync region lists ${rebuild.unreadable === 1 ? 'it' : 'them'}.`
          }`;
    case 'failed':
      return 'The index could not be rebuilt: try again.';
  }
}

/**
 * Rebuilding the index (UC-17 AF-01, FR-NO-19): every file of the vault folder read again, each matched to its item, the
 * changes other apps made taken in, and the links, tags and search built anew. Its progress is announced.
 */
function RebuildIndex({ store }: { store: StoreApi<VaultScanState> }) {
  const rebuild = useStore(store, (state) => state.rebuild);
  const rebuildIndex = useStore(store, (state) => state.rebuildIndex);
  const id = useId();
  const text = rebuildText(rebuild);
  return (
    <section aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>The index</h2>
      <p id={`${id}-hint`} className="field-hint">
        The index finds your notes, their links and tags. Rebuilding it reads every file of the vault again: nothing is
        made twice, and nothing unchanged is uploaded again.
      </p>
      <button
        type="button"
        aria-describedby={`${id}-hint`}
        disabled={rebuild.status === 'running'}
        onClick={() => void rebuildIndex()}
      >
        Rebuild the index
      </button>
      <p role="status">{text}</p>
    </section>
  );
}

/**
 * This device's settings (UC-19 step 4): how notes open for writing, live preview or edit mode, and whether the
 * formatting toolbar shows (FR-NO-07), and where files added to notes go (UC-23). They are kept on this device only and
 * never synced. The index of the notes is rebuilt from here (UC-17 AF-01).
 */
export function SettingsScreen({
  notes,
  whereKept,
  vaultScan,
}: {
  notes: StoreApi<NotesState>;
  whereKept: StoreApi<WhereKeptState>;
  /** Rebuilding the index (UC-17 AF-01); offered with a vault's notes. */
  vaultScan?: StoreApi<VaultScanState>;
}) {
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
      <WhereKept store={whereKept} />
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
          {vaultScan === undefined ? null : <RebuildIndex store={vaultScan} />}
        </>
      ) : (
        <p>Writing settings need a vault: sign in to a server and create or unlock it.</p>
      )}
    </section>
  );
}
