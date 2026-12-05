import { describeNameProblem, type VaultTreeFolder } from '@mosaic/core';
import { useEffect, useId, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { NotesProblem, NotesState, OpenNote, SaveFailure, SavingState } from '../stores/notes-store';

function describeProblem(problem: NotesProblem): string {
  switch (problem.kind) {
    case 'name':
      return describeNameProblem(problem.problem);
    case 'folder':
      return `The folder cannot be used. ${describeNameProblem(problem.problem)}`;
    case 'templates-folder-not-set':
      return 'No templates folder is set. Choose one, or create a blank note.';
    case 'template-not-found':
      return 'That template is no longer in the templates folder.';
    case 'locked':
      return "The vault's keys are not on this device: unlock the vault to create notes.";
    case 'unavailable':
      return 'The vault folder cannot be used right now.';
  }
}

const SAVING: Readonly<Record<Exclude<SavingState, 'failed'>, string>> = {
  saved: 'Saved.',
  unsaved: 'Not saved yet.',
  saving: 'Saving…',
};

const FAILURE: Readonly<Record<SaveFailure, string>> = {
  permission: 'this device does not allow writing to the vault folder',
  'disk-full': 'the disk is full',
  quota: "the browser's storage for Mosaic is full",
  'folder-missing': 'the vault folder is gone',
  unknown: 'the vault folder cannot be written',
  locked: "the vault's keys are not on this device: unlock the vault",
};

/** Where the open note's saving stands, and why it failed (UC-19 AF-02). */
export function describeSaving(note: Pick<OpenNote, 'saving' | 'failure'>): string {
  if (note.saving !== 'failed') {
    return SAVING[note.saving];
  }
  return `Not saved: ${FAILURE[note.failure ?? 'unknown']}. Your text stays here, and is saved at your next change.`;
}

interface TreeActions {
  onOpen: (path: string) => void;
  onCreateIn: (folder: string) => void;
  openPath: string | null;
}

/** A folder of the file tree and what it holds (FR-NO-09), with the action to create a note in it (UC-18 step 1). */
function FolderItem({ folder, actions }: { folder: VaultTreeFolder; actions: TreeActions }) {
  return (
    <li className="notes-folder">
      <details open>
        <summary>{folder.name}</summary>
        <button
          type="button"
          className="notes-new-here"
          aria-label={`New note in ${folder.path}`}
          onClick={() => {
            actions.onCreateIn(folder.path);
          }}
        >
          New note here
        </button>
        <FolderContents folder={folder} actions={actions} />
      </details>
    </li>
  );
}

function FolderContents({ folder, actions }: { folder: VaultTreeFolder; actions: TreeActions }) {
  if (folder.folders.length === 0 && folder.files.length === 0) {
    return null;
  }
  return (
    <ul>
      {folder.folders.map((child) => (
        <FolderItem key={child.path} folder={child} actions={actions} />
      ))}
      {folder.files.map((file) => (
        <li key={file.path} className="notes-file">
          {file.note ? (
            <button
              type="button"
              aria-current={actions.openPath === file.path ? 'page' : undefined}
              onClick={() => {
                actions.onOpen(file.path);
              }}
            >
              {file.name}
            </button>
          ) : (
            <span>{file.name}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Steps 1–3 and both alternative flows: the note's name and folder, its template, and the templates folder to choose
 * when none is set (AF-02). The form stays open, saying why, until the note is created (AF-01).
 */
function NewNoteForm({ store }: { store: StoreApi<NotesState> }) {
  const creating = useStore(store, (state) => state.creating);
  const folders = useStore(store, (state) => state.folders);
  const templates = useStore(store, (state) => state.templates);
  const problem = useStore(store, (state) => state.createProblem);
  const busy = useStore(store, (state) => state.busy);
  const create = useStore(store, (state) => state.create);
  const cancel = useStore(store, (state) => state.cancelCreating);
  const chooseTemplatesFolder = useStore(store, (state) => state.chooseTemplatesFolder);
  const [name, setName] = useState('');
  const [folder, setFolder] = useState(creating?.folder ?? '');
  const [template, setTemplate] = useState('');
  const [templatesFolder, setTemplatesFolder] = useState('');
  const id = useId();

  return (
    <form
      aria-label="New note"
      className="notes-form"
      onSubmit={(event) => {
        event.preventDefault();
        void create({ name, folder, ...(template === '' ? {} : { template }) });
      }}
    >
      <h2>New note</h2>
      <div className="field">
        <label htmlFor={`${id}-name`}>Name</label>
        <input
          id={`${id}-name`}
          type="text"
          autoComplete="off"
          value={name}
          autoFocus
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </div>
      <div className="field">
        <label htmlFor={`${id}-folder`}>Folder</label>
        <input
          id={`${id}-folder`}
          type="text"
          autoComplete="off"
          list={`${id}-folders`}
          placeholder="The top of the vault"
          value={folder}
          onChange={(event) => {
            setFolder(event.target.value);
          }}
        />
        <datalist id={`${id}-folders`}>
          {folders.map((path) => (
            <option key={path} value={path} />
          ))}
        </datalist>
      </div>
      {templates.folder === null ? (
        <p>No templates folder is set: choose one to create notes from its templates, or create a blank note.</p>
      ) : (
        <div className="field">
          <label htmlFor={`${id}-template`}>Template</label>
          <select
            id={`${id}-template`}
            value={template}
            onChange={(event) => {
              setTemplate(event.target.value);
            }}
          >
            <option value="">Blank note</option>
            {templates.templates.map((each) => (
              <option key={each.path} value={each.name}>
                {each.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="field notes-templates-folder">
        <label htmlFor={`${id}-templates`}>Templates folder</label>
        <input
          id={`${id}-templates`}
          type="text"
          autoComplete="off"
          list={`${id}-folders`}
          placeholder={templates.folder ?? 'None'}
          value={templatesFolder}
          onChange={(event) => {
            setTemplatesFolder(event.target.value);
          }}
        />
        <button
          type="button"
          onClick={() => {
            void chooseTemplatesFolder(templatesFolder).then(() => {
              setTemplate('');
            });
          }}
        >
          Use as the templates folder
        </button>
      </div>
      {problem === null ? null : (
        <p role="alert" className="field-error">
          {describeProblem(problem)}
        </p>
      )}
      <div className="shell-dialog-actions">
        <button type="button" onClick={cancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" disabled={busy}>
          {busy ? 'Creating…' : 'Create the note'}
        </button>
      </div>
    </form>
  );
}

/**
 * Step 4: the note open for writing, in a plain editor until UC-19 brings live preview and the edit and read modes. The
 * text is saved a moment after typing stops, and when the editor loses focus.
 */
function NoteEditor({ note, store }: { note: OpenNote; store: StoreApi<NotesState> }) {
  const edit = useStore(store, (state) => state.edit);
  const flush = useStore(store, (state) => state.flush);
  const editor = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    editor.current?.focus();
  }, [note.path]);

  return (
    <section aria-labelledby="note-heading" className="notes-editor">
      <h2 id="note-heading">{note.name}</h2>
      <p className="notes-path">{note.path}</p>
      <textarea
        ref={editor}
        aria-label={`Text of ${note.name}`}
        value={note.text}
        spellCheck
        onChange={(event) => {
          edit(event.target.value);
        }}
        onBlur={() => {
          void flush();
        }}
      />
      <p role="status" className={note.saving === 'failed' ? 'field-error' : 'notes-saving'}>
        {describeSaving(note)}
      </p>
    </section>
  );
}

/**
 * The vault's notes (UC-18): the vault folder's file tree, from which a note is created in a folder or at the vault's top,
 * blank or from a template, and opened for writing. The Today dashboard's new-note action comes with UC-38.
 */
export function NotesScreen({ store }: { store: StoreApi<NotesState> }) {
  const available = useStore(store, (state) => state.available);
  const tree = useStore(store, (state) => state.tree);
  const loadProblem = useStore(store, (state) => state.loadProblem);
  const creating = useStore(store, (state) => state.creating);
  const open = useStore(store, (state) => state.open);
  const load = useStore(store, (state) => state.load);
  const startCreating = useStore(store, (state) => state.startCreating);
  const openNote = useStore(store, (state) => state.openNote);

  useEffect(() => {
    void load();
  }, [load]);

  if (!available) {
    return (
      <section aria-labelledby="notes-heading">
        <h1 id="notes-heading">Notes</h1>
        <p>Notes need a vault: sign in to a server and create or unlock it.</p>
      </section>
    );
  }

  const actions: TreeActions = {
    onOpen: (path) => void openNote(path),
    onCreateIn: startCreating,
    openPath: open?.path ?? null,
  };
  const empty = tree !== null && tree.folders.length === 0 && tree.files.length === 0;

  return (
    <section aria-labelledby="notes-heading" className="notes">
      <h1 id="notes-heading">Notes</h1>
      {loadProblem === null ? null : <p role="alert">{describeProblem(loadProblem)}</p>}
      <div className="notes-layout">
        <nav aria-label="Files" className="notes-tree">
          <button
            type="button"
            onClick={() => {
              startCreating('');
            }}
          >
            New note
          </button>
          {empty ? <p>The vault holds no notes yet.</p> : null}
          {tree === null ? null : <FolderContents folder={tree} actions={actions} />}
        </nav>
        <div className="notes-pane">
          {creating === null ? null : <NewNoteForm key={creating.folder} store={store} />}
          {creating === null && open !== null ? <NoteEditor note={open} store={store} /> : null}
        </div>
      </div>
    </section>
  );
}
