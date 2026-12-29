import {
  checklistLineAt,
  describeNameProblem,
  formatBytes,
  noteTitle,
  tagKey,
  type Backlink,
  type ConflictCopy,
  type PinnedNote,
  type VaultTreeFolder,
} from '@mosaic/core';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';

import { NoteEditor, type NoteEditorLinks } from '../editor/NoteEditor';
import type { EmbedFiles } from '../editor/embeds';
import { exportDiagram } from '../diagrams/diagram-export';
import {
  DiagramExportContext,
  DiagramThemeContext,
  EmbedFilesContext,
  renderMarkdown,
} from '../editor/render-markdown';
import { conflictCopiesOf } from '../stores/notes-store';
import type {
  AttachProblem,
  BesideCopy,
  ChecklistNotice,
  ChecklistTaskForm,
  LinkNotice,
  NoteNotice,
  NotesProblem,
  NotesState,
  OpenNote,
  OrganizeForm,
  Organized,
  PinChangeShown,
  SaveFailure,
  SavingState,
  TrashNotice,
} from '../stores/notes-store';
import type { ImageExportState } from '../stores/image-export-store';
import type { SearchState } from '../stores/search-store';
import { createTaskStore, type TaskState } from '../stores/task-store';
import type { Theme } from '../theme/theme';
import { ImageExport } from './ImageExport';
import { NoteSearch } from './NoteSearch';
import { TaskForm } from './TaskForm';

/** No tasks here: no checklist line offers one (UC-37). */
const NO_TASK_STORE = createTaskStore({ workItems: null, notes: null });

export function describeProblem(problem: NotesProblem): string {
  switch (problem.kind) {
    case 'name':
      return describeNameProblem(problem.problem);
    case 'folder':
      return `The folder cannot be used. ${describeNameProblem(problem.problem)}`;
    case 'templates-folder-not-set':
      return 'No templates folder is set. Choose one, or create a blank note.';
    case 'template-not-found':
      return 'That template is no longer in the templates folder.';
    case 'into-itself':
      return 'A folder cannot be moved into itself or into a folder inside it.';
    case 'not-found':
      return 'That file or folder is no longer in the vault folder.';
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

/** Why a file of the vault could not be written, as the notes and the drawing screens say it. */
export function describeSaveFailure(failure: SaveFailure): string {
  return FAILURE[failure];
}

/** Where the open note's saving stands, and why it failed (UC-19 AF-02). */
export function describeSaving(note: Pick<OpenNote, 'saving' | 'failure'>): string {
  if (note.saving !== 'failed') {
    return SAVING[note.saving];
  }
  return `Not saved: ${FAILURE[note.failure ?? 'unknown']}. Your text stays here, and is saved at your next change.`;
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

/** What the last organizing did, said beside the tree (UC-20). */
export function describeOrganized(organized: Organized): string {
  if (organized.action === 'created') {
    return `Folder “${organized.path}” created.`;
  }
  if (organized.action === 'trashed') {
    if (organized.kind !== 'folder') {
      return `Moved “${organized.path}” to the Trash.`;
    }
    const inside = [
      ...(organized.files > 0 ? [plural(organized.files, 'file')] : []),
      ...(organized.folders > 1 ? [plural(organized.folders - 1, 'folder')] : []),
    ];
    return inside.length === 0
      ? `Moved the folder “${organized.path}” to the Trash.`
      : `Moved the folder “${organized.path}” to the Trash with ${inside.join(' and ')} in it.`;
  }
  const done = `${organized.action === 'renamed' ? 'Renamed' : 'Moved'} “${organized.from}” to “${organized.to}”.`;
  return organized.links === 0
    ? done
    : `${done} ${plural(organized.links, 'link')} updated in ${plural(organized.notes, 'note')}.`;
}

/**
 * A note, drawing or file deleted here that came back because another device changed it meanwhile (UC-50), or one
 * changed here and deleted permanently on another device, kept as a new one (UC-52, FR-SY-27): named by its title, with
 * the other device's name when it is known, never its text.
 */
export function describeCameBack(notice: TrashNotice): string {
  const name = notice.path.slice(notice.path.lastIndexOf('/') + 1).replace(/\.md$/iu, '');
  if (notice.kind === 'kept') {
    return `“${name}” came back: you changed it after it was deleted${notice.by === null ? '' : ` on ${notice.by}`}.`;
  }
  return `“${name}” came back from the Trash: ${notice.by} edited it after it was deleted.`;
}

/** What the last pin action did (UC-24), said beside the tree. */
export function describePinChange(change: PinChangeShown): string {
  return `${change.pinned ? 'Pinned' : 'Unpinned'} “${noteTitle(change.path)}”.`;
}

/** The search's state where the screen has none to show: nothing is ever searched. */
const NO_SEARCH = createStore<Pick<SearchState, 'query' | 'tag'>>()(() => ({ query: '', tag: null }));

/** The rename or move form, on a file or folder of the tree. */
type EntryForm = Exclude<OrganizeForm, { action: 'new-folder' }>;

/** The kind of data a tree entry carries while dragged: its vault path. */
const DRAGGED_PATH = 'application/x-mosaic-path';

interface TreeActions {
  onOpen: (path: string) => void;
  /** Opens a drawing in the canvas (UC-26, FR-DG-05). */
  onOpenDrawing: (path: string) => void;
  onCreateIn: (folder: string) => void;
  /** Opens the new-drawing form for a folder (UC-26 step 1). */
  onCreateDrawingIn: (folder: string) => void;
  onNewFolderIn: (folder: string) => void;
  onRename: (path: string) => void;
  onMove: (path: string) => void;
  /** Moves the dragged entry into `folder` (`''`: the vault's top). */
  onDropInto: (path: string, folder: string) => void;
  /** Pins the note at `path`, or unpins it when it is pinned (UC-24, AF-01). */
  onTogglePin: (path: string) => void;
  /** Puts the file or folder at `path` in the Trash (UC-50), with no confirmation: the Trash is the undo. */
  onTrash: (path: string) => void;
  openPath: string | null;
  /** The paths of the pinned notes. */
  pinnedPaths: ReadonlySet<string>;
}

/** Makes a tree entry draggable onto a folder; Move is the keyboard's way to do the same. */
function draggable(path: string) {
  return {
    draggable: true,
    onDragStart: (event: React.DragEvent) => {
      event.stopPropagation();
      event.dataTransfer.setData(DRAGGED_PATH, path);
      event.dataTransfer.effectAllowed = 'move';
    },
  };
}

/** Makes an element of the tree take an entry dropped on it into `folder`. */
function dropTarget(folder: string, actions: TreeActions) {
  return {
    onDragOver: (event: React.DragEvent) => {
      if (event.dataTransfer.types.includes(DRAGGED_PATH)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      }
    },
    onDrop: (event: React.DragEvent) => {
      const path = event.dataTransfer.getData(DRAGGED_PATH);
      if (path !== '') {
        event.preventDefault();
        event.stopPropagation();
        actions.onDropInto(path, folder);
      }
    },
  };
}

/** Pin or Unpin for a note of the tree (UC-24): one action, which unpins a pinned note (AF-01). */
function PinAction({ path, actions }: { path: string; actions: TreeActions }) {
  const pinned = actions.pinnedPaths.has(path);
  return (
    <button
      type="button"
      className="button-quiet button-small"
      aria-label={`${pinned ? 'Unpin' : 'Pin'} ${path}`}
      onClick={() => {
        actions.onTogglePin(path);
      }}
    >
      {pinned ? 'Unpin' : 'Pin'}
    </button>
  );
}

/** A pinned note's mark in the tree; its Unpin action says the same to a screen reader. */
function PinMark() {
  return (
    <span className="notes-pin-mark" aria-hidden="true" title="Pinned">
      <svg viewBox="0 0 16 16" width="12" height="12" focusable="false">
        <path d="M10.5 1.5 14.5 5.5 12 6.5 9.5 9 10 12.5 8.5 14 5.5 11 2 14.5 1.5 14 5 10.5 2 7.5 3.5 6 7 6.5 9.5 4Z" />
      </svg>
    </span>
  );
}

/**
 * A file's mark in the tree when a conflict copy is beside it (UC-16 step 2): the copies themselves are listed as the
 * ordinary files they are, just below it.
 */
function ConflictMark() {
  return (
    <span className="notes-conflict-mark" title="Has a conflict copy beside it">
      Conflict copy
    </span>
  );
}

/** Rename, Move and Delete for a file or folder of the tree (UC-20, UC-50), and Pin for a note (UC-24). */
function EntryActions({ path, actions, note = false }: { path: string; actions: TreeActions; note?: boolean }) {
  return (
    <span className="notes-entry-actions">
      <button
        type="button"
        className="button-quiet button-small"
        aria-label={`Rename ${path}`}
        onClick={() => {
          actions.onRename(path);
        }}
      >
        Rename
      </button>
      <button
        type="button"
        className="button-quiet button-small"
        aria-label={`Move ${path}`}
        onClick={() => {
          actions.onMove(path);
        }}
      >
        Move
      </button>
      {note ? <PinAction path={path} actions={actions} /> : null}
      <button
        type="button"
        className="button-quiet button-small"
        aria-label={`Delete ${path}`}
        onClick={() => {
          actions.onTrash(path);
        }}
      >
        Delete
      </button>
    </span>
  );
}

/**
 * A folder of the file tree and what it holds (FR-NO-09), with the actions to create a note or a folder in it (UC-18
 * step 1, UC-20), rename it and move it; an entry dragged onto it moves into it.
 */
function FolderItem({ folder, actions }: { folder: VaultTreeFolder; actions: TreeActions }) {
  return (
    <li className="notes-folder" {...dropTarget(folder.path, actions)}>
      <details open>
        <summary {...draggable(folder.path)}>{folder.name}</summary>
        <span className="notes-entry-actions">
          <button
            type="button"
            className="notes-new-here button-quiet button-small"
            aria-label={`New note in ${folder.path}`}
            onClick={() => {
              actions.onCreateIn(folder.path);
            }}
          >
            New note here
          </button>
          <button
            type="button"
            className="notes-new-here button-quiet button-small"
            aria-label={`New drawing in ${folder.path}`}
            onClick={() => {
              actions.onCreateDrawingIn(folder.path);
            }}
          >
            New drawing here
          </button>
          <button
            type="button"
            className="notes-new-here button-quiet button-small"
            aria-label={`New folder in ${folder.path}`}
            onClick={() => {
              actions.onNewFolderIn(folder.path);
            }}
          >
            New folder here
          </button>
        </span>
        <EntryActions path={folder.path} actions={actions} />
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
              className="notes-file-name"
              aria-current={actions.openPath === file.path ? 'page' : undefined}
              {...draggable(file.path)}
              onClick={() => {
                actions.onOpen(file.path);
              }}
            >
              {file.name}
            </button>
          ) : file.drawing === true ? (
            <button
              type="button"
              className="notes-file-name notes-drawing-name"
              aria-label={`Open the drawing ${file.path}`}
              {...draggable(file.path)}
              onClick={() => {
                actions.onOpenDrawing(file.path);
              }}
            >
              {file.name}
            </button>
          ) : (
            <span className="notes-file-name" {...draggable(file.path)}>
              {file.name}
            </span>
          )}
          {file.note && actions.pinnedPaths.has(file.path) ? <PinMark /> : null}
          {file.conflictCopies === undefined ? null : <ConflictMark />}
          <EntryActions path={file.path} actions={actions} note={file.note} />
        </li>
      ))}
    </ul>
  );
}

/** A folder made empty in another (UC-20 step 1): its name and the folder it goes in, the top of the vault by default. */
function NewFolderForm({ parent, store }: { parent: string; store: StoreApi<NotesState> }) {
  const folders = useStore(store, (state) => state.folders);
  const problem = useStore(store, (state) => state.organizeProblem);
  const busy = useStore(store, (state) => state.busy);
  const createFolder = useStore(store, (state) => state.createFolder);
  const cancel = useStore(store, (state) => state.cancelOrganizing);
  const [name, setName] = useState('');
  const [folder, setFolder] = useState(parent);
  const id = useId();

  return (
    <form
      aria-label="New folder"
      className="notes-form"
      onSubmit={(event) => {
        event.preventDefault();
        void createFolder(folder, name);
      }}
    >
      <h2>New folder</h2>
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
        <label htmlFor={`${id}-folder`}>In the folder</label>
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
      <OrganizeFooter problem={problem} busy={busy} cancel={cancel} submit="Create the folder" />
    </form>
  );
}

function OrganizeFooter({
  problem,
  busy,
  cancel,
  submit,
}: {
  problem: NotesProblem | null;
  busy: boolean;
  cancel: () => void;
  submit: string;
}) {
  return (
    <>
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
          {submit}
        </button>
      </div>
    </>
  );
}

/** A note's, file's or folder's new name (UC-20): a note's without `.md`, another file's with its extension. */
function RenameForm({ form, store }: { form: EntryForm; store: StoreApi<NotesState> }) {
  const problem = useStore(store, (state) => state.organizeProblem);
  const busy = useStore(store, (state) => state.busy);
  const rename = useStore(store, (state) => state.rename);
  const cancel = useStore(store, (state) => state.cancelOrganizing);
  const [name, setName] = useState(form.name);
  const id = useId();

  return (
    <form
      aria-label="Rename"
      className="notes-form"
      onSubmit={(event) => {
        event.preventDefault();
        void rename(form.path, name);
      }}
    >
      <h2>Rename “{form.name}”</h2>
      <p className="notes-path">{form.path}</p>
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
      <p>Links to it in other notes are updated.</p>
      <OrganizeFooter problem={problem} busy={busy} cancel={cancel} submit="Rename" />
    </form>
  );
}

function folderOf(path: string): string {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
}

/**
 * The folder a note, file or folder moves to (UC-20), picked from the vault's folders: its own folder is left out, and
 * for a folder, itself and those inside it (AF-02).
 */
function MoveForm({ form, store }: { form: EntryForm; store: StoreApi<NotesState> }) {
  const folders = useStore(store, (state) => state.folders);
  const problem = useStore(store, (state) => state.organizeProblem);
  const busy = useStore(store, (state) => state.busy);
  const move = useStore(store, (state) => state.move);
  const cancel = useStore(store, (state) => state.cancelOrganizing);
  const current = folderOf(form.path);
  const choices = ['']
    .concat(folders)
    .filter(
      (folder) =>
        folder !== current && !(form.kind === 'folder' && (folder === form.path || folder.startsWith(`${form.path}/`))),
    );
  const [folder, setFolder] = useState(choices[0] ?? '');
  const id = useId();

  return (
    <form
      aria-label="Move"
      className="notes-form"
      onSubmit={(event) => {
        event.preventDefault();
        void move(form.path, folder);
      }}
    >
      <h2>Move “{form.name}”</h2>
      <p className="notes-path">{form.path}</p>
      <div className="field">
        <label htmlFor={`${id}-folder`}>Move to</label>
        <select
          id={`${id}-folder`}
          value={folder}
          autoFocus
          onChange={(event) => {
            setFolder(event.target.value);
          }}
        >
          {choices.map((each) => (
            <option key={each} value={each}>
              {each === '' ? 'The top of the vault' : each}
            </option>
          ))}
        </select>
      </div>
      <p>Links to it in other notes are updated.</p>
      <OrganizeFooter problem={problem} busy={busy} cancel={cancel} submit="Move" />
    </form>
  );
}

function OrganizePane({ form, store }: { form: OrganizeForm; store: StoreApi<NotesState> }) {
  switch (form.action) {
    case 'new-folder':
      return <NewFolderForm key={form.parent} parent={form.parent} store={store} />;
    case 'rename':
      return <RenameForm key={form.path} form={form} store={store} />;
    case 'move':
      return <MoveForm key={form.path} form={form} store={store} />;
  }
}

/**
 * Steps 1–3 and both alternative flows: the note's name and folder, its template, and the templates folder to choose
 * when none is set (AF-02). The form stays open, saying why, until the note is created (AF-01).
 */
/** A new drawing (UC-26 step 1): its name, checked as a note's (AF-01), and its folder, the top of the vault by default. */
function NewDrawingForm({ store }: { store: StoreApi<NotesState> }) {
  const creating = useStore(store, (state) => state.creatingDrawing);
  const folders = useStore(store, (state) => state.folders);
  const problem = useStore(store, (state) => state.drawingProblem);
  const busy = useStore(store, (state) => state.busy);
  const createDrawing = useStore(store, (state) => state.createDrawing);
  const cancel = useStore(store, (state) => state.cancelCreatingDrawing);
  const [name, setName] = useState('');
  const [folder, setFolder] = useState(creating?.folder ?? '');
  const id = useId();

  return (
    <form
      aria-label="New drawing"
      className="notes-form"
      onSubmit={(event) => {
        event.preventDefault();
        void createDrawing({ name, folder });
      }}
    >
      <h2>New drawing</h2>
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
      <OrganizeFooter
        problem={problem}
        busy={busy}
        cancel={cancel}
        submit={busy ? 'Creating…' : 'Create the drawing'}
      />
    </form>
  );
}

function NewNoteForm({ store }: { store: StoreApi<NotesState> }) {
  const creating = useStore(store, (state) => state.creating);
  const folders = useStore(store, (state) => state.folders);
  const templates = useStore(store, (state) => state.templates);
  const problem = useStore(store, (state) => state.createProblem);
  const busy = useStore(store, (state) => state.busy);
  const create = useStore(store, (state) => state.create);
  const cancel = useStore(store, (state) => state.cancelCreating);
  const chooseTemplatesFolder = useStore(store, (state) => state.chooseTemplatesFolder);
  const [name, setName] = useState(creating?.name ?? '');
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

function describeNotice(notice: NoteNotice): string {
  if (notice.kind === 'updated') {
    return `Updated with a change from ${notice.by}.`;
  }
  return `${notice.by} changed the same lines: its version is saved beside this note as “${noteTitle(notice.copy)}”.`;
}

/** What following a link found instead of a note to open (UC-21). */
export function describeLinkNotice(notice: LinkNotice): string {
  switch (notice.kind) {
    case 'heading-missing':
      return `“${notice.note}” has no heading “${notice.heading}”: it opens at its start.`;
    case 'not-a-note':
      return `“${notice.path}” is not a note, so it does not open here.`;
    case 'not-in-vault':
      return `“${notice.path}” is not in the vault.`;
    case 'cannot-open':
      return `“${notice.path}” cannot be opened: no app on this device opens it.`;
    case 'program':
      return `“${notice.path}” is a program or a script: Mosaic does not start programs from the vault.`;
  }
}

/** Why a file was not added to the note (UC-23). */
export function describeAttachProblem(problem: AttachProblem): string {
  switch (problem.kind) {
    case 'too-large':
      return `“${problem.name}” is larger than the item limit (${formatBytes(problem.limitBytes)}): it was not added.`;
    case 'write-failed':
      return `“${problem.name}” was not added: ${FAILURE[problem.problem]}.`;
    default:
      return `“${problem.name}” was not added. ${describeProblem(problem)}`;
  }
}

/** A backlink's context: its line, the link in it marked. */
function BacklinkContext({ text, start, end }: { text: string; start: number; end: number }) {
  return (
    <>
      {text.slice(0, start)}
      <mark>{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  );
}

/**
 * The notes linking to the open one (UC-21 step 3, FR-NO-12), each with the line of each of its links as context: the
 * note opens from its name, and at that line from its context. It follows the notes as they change or arrive.
 */
function Backlinks({ store }: { store: StoreApi<NotesState> }) {
  const backlinks = useStore(store, (state) => state.backlinks);
  const openNote = useStore(store, (state) => state.openNote);
  const id = useId();

  let content;
  if (backlinks === null) {
    content = <p className="state-note">Reading the notes that link here…</p>;
  } else if (backlinks === 'unavailable') {
    content = <p className="state-note">The notes that link here cannot be read right now.</p>;
  } else if (backlinks.length === 0) {
    content = <p className="state-note">No notes link here yet.</p>;
  } else {
    content = (
      <ul>
        {backlinks.map((backlink: Backlink) => (
          <li key={backlink.source}>
            <button
              type="button"
              className="notes-file-name"
              onClick={() => {
                void openNote(backlink.source);
              }}
            >
              {noteTitle(backlink.source)}
            </button>
            {backlink.source.includes('/') ? <span className="notes-path"> {backlink.source}</span> : null}
            <ul>
              {backlink.links.map((link) => (
                <li key={`${String(link.context.line)}:${String(link.context.start)}`}>
                  <button
                    type="button"
                    className="notes-backlink-context"
                    onClick={() => {
                      void openNote(backlink.source, { line: link.context.line });
                    }}
                  >
                    <BacklinkContext {...link.context} />
                  </button>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <section aria-labelledby={id} className="notes-backlinks">
      <h3 id={id}>Backlinks</h3>
      {content}
    </section>
  );
}

/** The link an event in read mode happened on, if any: a link to a note or file of the vault (UC-21). */
function noteLinkOf(event: SyntheticEvent): { path: string; subpath: string | null } | null {
  const element = event.target instanceof Element ? event.target.closest('[data-note-link]') : null;
  if (element === null) {
    return null;
  }
  return { path: element.getAttribute('data-note-link') ?? '', subpath: element.getAttribute('data-note-subpath') };
}

/** The tag an event in read mode happened on, if any (UC-22): pressing it searches the notes with it. */
function noteTagOf(event: SyntheticEvent): string | null {
  const element = event.target instanceof Element ? event.target.closest('[data-note-tag]') : null;
  return element?.getAttribute('data-note-tag') ?? null;
}

/** The task a link pressed in read mode leads to, if any (UC-37). */
function taskLinkOf(event: SyntheticEvent): string | null {
  const element = event.target instanceof Element ? event.target.closest('[data-task-link]') : null;
  return element?.getAttribute('data-task-link') ?? null;
}

/** The checklist line whose Make a task was pressed in read mode, by its line from 0, if any (UC-37 step 1). */
function checklistLineOf(event: SyntheticEvent): number | null {
  const element = event.target instanceof Element ? event.target.closest('[data-checklist-line]') : null;
  const line = element?.getAttribute('data-checklist-line');
  return line === undefined || line === null ? null : Number(line);
}

/** What making a task of a checklist line did (UC-37 step 4). */
export function describeChecklistNotice(notice: ChecklistNotice): string {
  return notice.rewritten
    ? `The task is in ${notice.project}, and its line now links to it.`
    : `The task is in ${notice.project}, but its line changed meanwhile, so the note was left as it is.`;
}

/**
 * The task form for a checklist line (UC-37 step 2): its text as the title, a longer one's rest as the description,
 * which it says (AF-01); the note linked; the Inbox picked. Once the task is made, its line is rewritten (step 4).
 */
function ChecklistTaskFormView({
  form,
  store,
  tasks,
}: {
  form: ChecklistTaskForm;
  store: StoreApi<NotesState>;
  tasks: StoreApi<TaskState>;
}) {
  const made = useStore(store, (state) => state.checklistTaskMade);
  const cancel = useStore(store, (state) => state.cancelChecklistTask);
  return (
    <TaskForm
      store={tasks}
      initial={{
        title: form.title,
        description: form.description ?? '',
        links: [form.path.replace(/\.md$/u, '')],
      }}
      notice={
        form.split
          ? 'The line is longer than a title holds: its first 200 characters are the title, and the rest the description.'
          : null
      }
      onDone={(task) => {
        if (task === null) {
          cancel();
          return;
        }
        void made(task, tasks.getState().placed?.projectName ?? 'its project');
      }}
    />
  );
}

/** Ctrl+E, or Cmd+E on a Mac: the one action between read mode and writing (FR-NO-05). */
function isReadingShortcut(event: KeyboardEvent): boolean {
  return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'e';
}

/** What a conflict copy's name says of it (UC-16 step 2). */
export function describeConflictCopy(copy: ConflictCopy): string {
  return `Conflict copy from ${copy.device}, ${copy.date}`;
}

/**
 * The open note's conflict copies (UC-16 step 2): each says whose version it holds and when, and opens beside the note
 * to compare (step 3).
 */
function ConflictCopies({ copies, store }: { copies: readonly ConflictCopy[]; store: StoreApi<NotesState> }) {
  const openBeside = useStore(store, (state) => state.openBeside);
  const beside = useStore(store, (state) => state.beside);
  if (copies.length === 0) {
    return null;
  }
  return (
    <section aria-label="Conflict copies" className="notes-conflicts">
      <ul>
        {copies.map((copy) => (
          <li key={copy.path}>
            <span>{describeConflictCopy(copy)}</span>{' '}
            {beside?.path === copy.path ? null : (
              <button
                type="button"
                onClick={() => {
                  void openBeside(copy.path);
                }}
              >
                Open side by side
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * A conflict copy beside its note (UC-16 step 3, FR-SY-19): its text to read and copy from, while the note beside it is
 * edited. It can be opened as the ordinary note it is to edit it too (AF-02), and deleted to the Trash once resolved
 * (step 4).
 */
function CopyPane({ copy, store }: { copy: BesideCopy; store: StoreApi<NotesState> }) {
  const openNote = useStore(store, (state) => state.openNote);
  const deleteCopy = useStore(store, (state) => state.deleteCopy);
  const closeBeside = useStore(store, (state) => state.closeBeside);
  const id = useId();
  const title = noteTitle(copy.path);
  return (
    <section aria-labelledby={id} className="notes-copy">
      <div className="note-header">
        <h2 id={id}>{title}</h2>
        <button
          type="button"
          onClick={() => {
            void openNote(copy.path);
          }}
        >
          Open the copy
        </button>
        <button
          type="button"
          className="button-danger"
          title="Move this copy to the Trash"
          onClick={() => {
            void deleteCopy(copy.path);
          }}
        >
          Delete the copy
        </button>
        <button type="button" onClick={closeBeside}>
          Close the copy
        </button>
      </div>
      <p className="notes-path">{describeConflictCopy(copy)}</p>
      <textarea readOnly aria-label={`Text of ${title}`} className="notes-copy-text" value={copy.text} />
    </section>
  );
}

/**
 * The open note, and a conflict copy side by side with it once one is opened beside it (FR-SY-19): two panes on a wide
 * screen; on a narrow one, the Android app's above all, one at a time with a toggle between them, the copy first since
 * it was just asked for. The note's pane stays in place either way, so its editor keeps its cursor and its history.
 */
function NotePanes({
  beside,
  store,
  children,
}: {
  beside: BesideCopy | null;
  store: StoreApi<NotesState>;
  children: ReactNode;
}) {
  // Which pane shows on a narrow screen, for the copy it was chosen with: another copy shows itself first again.
  const [choice, setChoice] = useState<{ path: string | null; shown: 'note' | 'copy' }>({ path: null, shown: 'copy' });
  const shown = choice.path === (beside?.path ?? null) ? choice.shown : 'copy';
  const setShown = (next: 'note' | 'copy') => {
    setChoice({ path: beside?.path ?? null, shown: next });
  };
  return (
    <div
      className={beside === null ? 'notes-panes' : 'notes-panes notes-side-by-side'}
      data-shown={beside === null ? undefined : shown}
    >
      {beside === null ? null : (
        <div role="group" aria-label="Show" className="notes-side-by-side-toggle">
          <button
            type="button"
            aria-pressed={shown === 'note'}
            onClick={() => {
              setShown('note');
            }}
          >
            Note
          </button>
          <button
            type="button"
            aria-pressed={shown === 'copy'}
            onClick={() => {
              setShown('copy');
            }}
          >
            Copy
          </button>
        </div>
      )}
      <div className="notes-pane-note">{children}</div>
      {beside === null ? null : (
        <div className="notes-pane-copy">
          <CopyPane copy={beside} store={store} />
        </div>
      )}
    </div>
  );
}

/**
 * The note open for writing (UC-18 step 4, UC-19): in the device's writing mode, live preview or edit mode, with the
 * formatting toolbar when it is on, and one action to read it rendered and back (FR-NO-04 to FR-NO-07). The text is
 * saved a moment after typing stops, when the editor loses focus and when the note closes; what happened to a change
 * from elsewhere (AF-01) and why a save failed (AF-02) are said beside it.
 */
function OpenNoteView({
  note,
  store,
  theme,
  onTag,
  onExportDiagram,
  tasks,
  onOpenTask,
}: {
  note: OpenNote;
  store: StoreApi<NotesState>;
  theme: Theme;
  /** Where checklist lines are made tasks (UC-37); without it, or while tasks cannot be made, no line offers one. */
  tasks?: StoreApi<TaskState>;
  /** Opens the task a link names (UC-37); without it, such a link opens nothing. */
  onOpenTask?: (id: string) => void;
  /** Searches the notes with a tag pressed in read mode, where the vault is searched. */
  onTag?: (tag: string) => void;
  /** Exports a diagram of the note, given its text (UC-27); without it, diagrams offer no export. */
  onExportDiagram?: (source: string) => void;
}) {
  const writing = useStore(store, (state) => state.writing);
  const reading = useStore(store, (state) => state.reading);
  const targets = useStore(store, (state) => state.targets);
  const linkNotice = useStore(store, (state) => state.linkNotice);
  const attachProblem = useStore(store, (state) => state.attachProblem);
  const attach = useStore(store, (state) => state.attach);
  const readFile = useStore(store, (state) => state.readFile);
  const embedsVersion = useStore(store, (state) => state.embedsVersion);
  const edit = useStore(store, (state) => state.edit);
  const flush = useStore(store, (state) => state.flush);
  const follow = useStore(store, (state) => state.follow);
  const headings = useStore(store, (state) => state.headings);
  const toggleReading = useStore(store, (state) => state.toggleReading);
  const pinned = useStore(store, (state) => state.pinned.some((each) => each.path === note.path));
  const togglePin = useStore(store, (state) => state.togglePin);
  const trash = useStore(store, (state) => state.trash);
  const tree = useStore(store, (state) => state.tree);
  const besideProblem = useStore(store, (state) => state.besideProblem);
  const copies = useMemo(() => conflictCopiesOf(tree, note.path), [tree, note.path]);
  const tasksAvailable = useStore(tasks ?? NO_TASK_STORE, (state) => state.available);
  const makeTasks = tasks !== undefined && tasksAvailable;
  const checklistTask = useStore(store, (state) => state.checklistTask);
  const checklistNotice = useStore(store, (state) => state.checklistNotice);
  const startChecklistTask = useStore(store, (state) => state.startChecklistTask);
  const article = useRef<HTMLElement>(null);
  // Embeds of the vault's images, PDFs and drawings are read from the vault (UC-23 step 3), anew when one changed on
  // another device, so a drawing's preview follows it (UC-26 step 3).
  const files = useMemo<EmbedFiles>(
    () => ({ read: readFile }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [readFile, embedsVersion],
  );
  const links = useMemo<NoteEditorLinks>(
    () => ({
      source: note.path,
      targets,
      headings,
      follow: (link) => void follow(link),
      files,
      ...(onOpenTask === undefined ? {} : { openTask: onOpenTask }),
    }),
    [note.path, targets, headings, follow, files, onOpenTask],
  );
  const rendered = useMemo(
    () => (reading ? renderMarkdown(note.text, { source: note.path, targets, makeTasks }) : null),
    [reading, note.text, note.path, targets, makeTasks],
  );
  /** Read mode's Make a task on a line, read from the text as it is now (UC-37 step 1). */
  const makeTaskOfLine = (line: number) => {
    const found = checklistLineAt(note.text, line);
    if (found !== null) {
      startChecklistTask(found);
    }
  };
  const jumpSeq = note.jump?.seq;
  const jumpHeading = note.jump?.heading ?? null;

  // In read mode, a followed link's heading is scrolled to (UC-21 step 3).
  useEffect(() => {
    if (!reading || jumpHeading === null || article.current === null) {
      return;
    }
    const heading = [...article.current.querySelectorAll('h1, h2, h3, h4, h5, h6')].find(
      (element) => element.textContent.trim() === jumpHeading,
    );
    heading?.scrollIntoView({ block: 'start' });
  }, [reading, jumpSeq, jumpHeading]);

  return (
    <section aria-labelledby="note-heading" className="notes-editor">
      <div className="note-header">
        <h2 id="note-heading">{note.name}</h2>
        <button
          type="button"
          aria-pressed={reading}
          aria-keyshortcuts="Control+E"
          title="Read mode (Ctrl+E)"
          onClick={toggleReading}
        >
          Read
        </button>
        <button
          type="button"
          onClick={() => {
            void togglePin(note.path);
          }}
        >
          {pinned ? 'Unpin' : 'Pin'}
        </button>
        <button
          type="button"
          className="button-danger"
          title="Move this note to the Trash"
          onClick={() => {
            void trash(note.path);
          }}
        >
          Delete
        </button>
      </div>
      <p className="notes-path">{note.path}</p>
      {note.notice === null ? null : (
        <p role="status" className="notes-notice">
          {describeNotice(note.notice)}
        </p>
      )}
      {linkNotice === null ? null : (
        <p role="status" className="notes-notice">
          {describeLinkNotice(linkNotice)}
        </p>
      )}
      {checklistNotice === null ? null : (
        <p role="status" className="notes-notice">
          {describeChecklistNotice(checklistNotice)}
        </p>
      )}
      {checklistTask === null || tasks === undefined ? null : (
        <ChecklistTaskFormView key={checklistTask.seq} form={checklistTask} store={store} tasks={tasks} />
      )}
      <ConflictCopies copies={copies} store={store} />
      {besideProblem === null ? null : (
        <p role="alert" className="field-error">
          {besideProblem.kind === 'not-found'
            ? 'The conflict copy is no longer beside this note.'
            : describeProblem(besideProblem)}
        </p>
      )}
      {attachProblem === null ? null : (
        <p role="alert" className="field-error">
          {describeAttachProblem(attachProblem)}
        </p>
      )}
      {reading ? (
        <article
          ref={article}
          aria-label={note.name}
          className="note-read"
          tabIndex={0}
          onClick={(event) => {
            const tag = noteTagOf(event);
            const link = noteLinkOf(event);
            const task = taskLinkOf(event);
            const line = makeTasks ? checklistLineOf(event) : null;
            if (task !== null) {
              event.preventDefault();
              onOpenTask?.(task);
            } else if (line !== null) {
              event.preventDefault();
              makeTaskOfLine(line);
            } else if (tag !== null && onTag !== undefined) {
              event.preventDefault();
              onTag(tag);
            } else if (link !== null) {
              event.preventDefault();
              void follow(link);
            }
          }}
          onKeyDown={(event) => {
            const tag = event.key === 'Enter' ? noteTagOf(event) : null;
            const link = event.key === 'Enter' ? noteLinkOf(event) : null;
            const task = event.key === 'Enter' ? taskLinkOf(event) : null;
            if (task !== null) {
              event.preventDefault();
              onOpenTask?.(task);
            } else if (tag !== null && onTag !== undefined) {
              event.preventDefault();
              onTag(tag);
            } else if (link !== null) {
              event.preventDefault();
              void follow(link);
            } else if (isReadingShortcut(event.nativeEvent)) {
              event.preventDefault();
              toggleReading();
            }
          }}
        >
          <DiagramThemeContext value={theme}>
            <DiagramExportContext value={onExportDiagram ?? null}>
              <EmbedFilesContext.Provider value={files}>{rendered}</EmbedFilesContext.Provider>
            </DiagramExportContext>
          </DiagramThemeContext>
        </article>
      ) : (
        <NoteEditor
          label={`Text of ${note.name}`}
          text={note.text}
          external={note.external}
          mode={writing.mode}
          toolbar={writing.toolbar}
          onChange={edit}
          onBlur={() => void flush()}
          onToggleReading={toggleReading}
          links={links}
          jump={note.jump}
          attach={attach}
          theme={theme}
          {...(onExportDiagram === undefined ? {} : { onExportDiagram })}
          {...(makeTasks ? { onMakeTask: startChecklistTask } : {})}
        />
      )}
      <p role="status" className={note.saving === 'failed' ? 'field-error' : 'notes-saving'}>
        {describeSaving(note)}
      </p>
      <Backlinks store={store} />
    </section>
  );
}

/**
 * The pinned notes (UC-24), above the file tree, by title: each opens from its name, its folder beside it. It shows
 * while a note is pinned; the Today dashboard lists the same notes once it exists (UC-38).
 */
function PinnedNotes({
  pinned,
  openPath,
  onOpen,
}: {
  pinned: readonly PinnedNote[];
  openPath: string | null;
  onOpen: (path: string) => void;
}) {
  const id = useId();
  if (pinned.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby={id} className="notes-pinned">
      <h2 id={id}>Pinned</h2>
      <ul>
        {pinned.map((note) => (
          <li key={note.itemId} className="notes-file">
            <button
              type="button"
              className="notes-file-name"
              aria-current={openPath === note.path ? 'page' : undefined}
              onClick={() => {
                onOpen(note.path);
              }}
            >
              {note.title}
            </button>
            {note.path.includes('/') ? <span className="notes-path"> {note.path}</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The vault's notes (UC-18): the vault folder's file tree, from which a note is created in a folder or at the vault's top,
 * blank or from a template, and opened for writing; and where the vault is organized (UC-20): folders made, files and
 * folders renamed and moved, by their actions or by dragging them onto a folder or the tree. Above the tree, the vault is
 * searched (UC-22): while a search is typed or a tag picked, its results show in the tree's place. The Today dashboard's
 * new-note action comes with UC-38.
 */
export function NotesScreen({
  store,
  search,
  theme = 'light',
  onOpenDrawing,
  exports,
  tasks,
  onOpenTask,
}: {
  store: StoreApi<NotesState>;
  search?: StoreApi<SearchState>;
  /** Where checklist lines are made tasks (UC-37); without it, no line offers one. */
  tasks?: StoreApi<TaskState>;
  /** Opens a task a link names (UC-37): the app's route to it; without it, such a link opens nothing. */
  onOpenTask?: (id: string) => void;
  /** Exporting a note's diagrams as images (UC-27); without it, diagrams offer no export. */
  exports?: StoreApi<ImageExportState>;
  /** The app's theme, whose colors the notes' diagrams and drawings' previews are drawn in (UC-25, UC-26). */
  theme?: Theme;
  /** Opens a drawing in the canvas (UC-26, FR-DG-05): the app's route to it. */
  onOpenDrawing?: (path: string) => void;
}) {
  const available = useStore(store, (state) => state.available);
  const tree = useStore(store, (state) => state.tree);
  const loadProblem = useStore(store, (state) => state.loadProblem);
  const creating = useStore(store, (state) => state.creating);
  const organizing = useStore(store, (state) => state.organizing);
  const organizeProblem = useStore(store, (state) => state.organizeProblem);
  const organized = useStore(store, (state) => state.organized);
  const pinned = useStore(store, (state) => state.pinned);
  const pinChange = useStore(store, (state) => state.pinChange);
  const pinProblem = useStore(store, (state) => state.pinProblem);
  const togglePin = useStore(store, (state) => state.togglePin);
  const trash = useStore(store, (state) => state.trash);
  const trashNotice = useStore(store, (state) => state.trashNotice);
  const open = useStore(store, (state) => state.open);
  const beside = useStore(store, (state) => state.beside);
  const load = useStore(store, (state) => state.load);
  const startCreating = useStore(store, (state) => state.startCreating);
  const creatingDrawing = useStore(store, (state) => state.creatingDrawing);
  const startCreatingDrawing = useStore(store, (state) => state.startCreatingDrawing);
  const openDrawing = useStore(store, (state) => state.openDrawing);
  const checklistTask = useStore(store, (state) => state.checklistTask);
  const drawingToOpen = useStore(store, (state) => state.drawingToOpen);
  const drawingOpened = useStore(store, (state) => state.drawingOpened);
  const startNewFolder = useStore(store, (state) => state.startNewFolder);
  const startRename = useStore(store, (state) => state.startRename);
  const startMove = useStore(store, (state) => state.startMove);
  const move = useStore(store, (state) => state.move);
  const openNote = useStore(store, (state) => state.openNote);
  const flush = useStore(store, (state) => state.flush);
  const searching = useStore(search ?? NO_SEARCH, (state) => state.query.trim() !== '' || state.tag !== null);

  useEffect(() => {
    void load();
  }, [load]);

  // A drawing asked to open (from the tree, a link or its preview, or just created) opens in the canvas.
  useEffect(() => {
    if (drawingToOpen === null || onOpenDrawing === undefined) {
      return;
    }
    drawingOpened();
    onOpenDrawing(drawingToOpen.path);
  }, [drawingToOpen, drawingOpened, onOpenDrawing]);

  // Typing waiting to be saved is saved when the notes close, or the page is hidden or left (UC-19 step 3).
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
    onOpenDrawing: (path) => void openDrawing(path),
    onCreateIn: startCreating,
    onCreateDrawingIn: startCreatingDrawing,
    onNewFolderIn: startNewFolder,
    onRename: startRename,
    onMove: startMove,
    onDropInto: (path, folder) => void move(path, folder),
    onTogglePin: (path) => void togglePin(path),
    onTrash: (path) => void trash(path),
    openPath: open?.path ?? null,
    pinnedPaths: new Set(pinned.map((note) => note.path)),
  };
  /** A form is open in the pane: its own button is the main one meanwhile, not New note. */
  const filling = creating !== null || creatingDrawing !== null || organizing !== null || checklistTask !== null;
  const empty = tree !== null && tree.folders.length === 0 && tree.files.length === 0;

  return (
    <section aria-labelledby="notes-heading" className="notes">
      <h1 id="notes-heading">Notes</h1>
      {loadProblem === null ? null : <p role="alert">{describeProblem(loadProblem)}</p>}
      <div className="notes-layout">
        <div className="notes-side">
          {search === undefined ? null : (
            <NoteSearch
              store={search}
              onOpen={(path, line) => void openNote(path, line === null ? undefined : { line })}
            />
          )}
          {searching ? null : <PinnedNotes pinned={pinned} openPath={actions.openPath} onOpen={actions.onOpen} />}
          {searching ? null : (
            <nav aria-label="Files" className="notes-tree" {...dropTarget('', actions)}>
              <div className="notes-tree-actions">
                <button
                  type="button"
                  className={filling ? undefined : 'button-primary'}
                  onClick={() => {
                    startCreating('');
                  }}
                >
                  New note
                </button>
                <button
                  type="button"
                  onClick={() => {
                    startCreatingDrawing('');
                  }}
                >
                  New drawing
                </button>
                <button
                  type="button"
                  onClick={() => {
                    startNewFolder('');
                  }}
                >
                  New folder
                </button>
              </div>
              {organizing === null && organizeProblem !== null ? (
                <p role="alert" className="field-error">
                  {describeProblem(organizeProblem)}
                </p>
              ) : null}
              {organized === null ? null : (
                <p role="status" className="notes-organized">
                  {describeOrganized(organized)}
                </p>
              )}
              {pinProblem === null ? null : (
                <p role="alert" className="field-error">
                  {describeProblem(pinProblem)}
                </p>
              )}
              {trashNotice?.kind === 'came-back' || trashNotice?.kind === 'kept' ? (
                <p role="status" className="notes-organized">
                  {describeCameBack(trashNotice)}
                </p>
              ) : null}
              {pinChange === null ? null : (
                <p role="status" className="notes-organized">
                  {describePinChange(pinChange)}
                </p>
              )}
              {empty ? <p className="state-note">The vault holds no notes yet.</p> : null}
              {tree === null ? null : <FolderContents folder={tree} actions={actions} />}
            </nav>
          )}
        </div>
        <div className="notes-pane">
          {exports === undefined ? null : <ImageExport store={exports} />}
          {creating === null ? null : <NewNoteForm key={`${creating.folder}\n${creating.name ?? ''}`} store={store} />}
          {creatingDrawing === null ? null : <NewDrawingForm key={creatingDrawing.folder} store={store} />}
          {organizing === null ? null : <OrganizePane form={organizing} store={store} />}
          {open === null && trashNotice?.kind === 'trashed' ? (
            <p role="status" className="notes-notice">
              {`${trashNotice.by} moved “${trashNotice.path}” to the Trash.`}
            </p>
          ) : null}
          {creating === null && creatingDrawing === null && organizing === null && open !== null ? (
            <NotePanes beside={beside} store={store}>
              <OpenNoteView
                key={open.path}
                note={open}
                store={store}
                theme={theme}
                {...(tasks === undefined ? {} : { tasks })}
                {...(onOpenTask === undefined ? {} : { onOpenTask })}
                {...(exports === undefined
                  ? {}
                  : {
                      // A diagram exports as the note shows it, in the theme, named after the note (UC-27 step 1).
                      onExportDiagram: (source: string) => {
                        exports.getState().start({
                          subject: 'diagram',
                          name: `${open.name} diagram`,
                          from: open.path,
                          render: (format) => exportDiagram(source, theme, format),
                        });
                      },
                    })}
                onTag={
                  search === undefined
                    ? undefined
                    : (tag) => {
                        search.getState().clear();
                        search.getState().pickTag(tagKey(tag));
                      }
                }
              />
            </NotePanes>
          ) : null}
        </div>
      </div>
    </section>
  );
}
