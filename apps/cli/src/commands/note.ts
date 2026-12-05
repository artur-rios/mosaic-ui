import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  MosaicError,
  NoteDocument,
  Notes,
  TemplatesFolderNotSetError,
  VaultKeyStore,
  VaultLockedError,
  type NoteSaveResult,
  type RecordStoreSyncItems,
  type SecureStorage,
  type SyncEngine,
  type VaultStore,
} from '@mosaic/core';

import { describeError, UsageError } from '../output';
import type { Services } from '../services';
import { openSync } from './sync';

type Warn = (code: string, message: string) => void;

/** `mosaic note create --json`'s shape: kept within a major version (NFR-24). The note's text is never in it. */
export interface NoteCreatedReport {
  itemId: string;
  /** Where the note is in the vault folder, `/`-separated, with its `.md`. */
  path: string;
  /** Whether the sync after it uploaded it; else it waits on this device for the next one (UC-15 AF-02). */
  synced: boolean;
}

/** `mosaic note templates --json`'s shape: kept within a major version (NFR-24). */
export interface NoteTemplatesReport {
  /** The templates folder, or null when none is set. */
  folder: string | null;
  /** Its templates by name, relative to it and without `.md`: what `--template` takes. */
  templates: string[];
}

/** `mosaic note templates-folder --json`'s shape. */
export interface TemplatesFolderReport {
  folder: string;
}

export interface CreateNoteOptions {
  name: string;
  /** The folder of the vault folder the note goes in; none or `''` is its top. */
  folder?: string;
  /** A template of the templates folder, by name; none is a blank note. */
  template?: string;
}

/** `mosaic note edit --json`'s shape: kept within a major version (NFR-24). The note's text is never in it. */
export interface NoteEditedReport {
  itemId: string | null;
  /** The note's path in the vault folder, `/`-separated, with its `.md`. */
  path: string;
  /** Whether the text changed, so the note was saved; else nothing was written or synced. */
  changed: boolean;
  /**
   * `unchanged`; `saved`; `merged` with a change the note had on disk meanwhile; or `conflict-copy` when that change was
   * on the same lines: the note holds the edit and that version is `conflictCopy` beside it (UC-19 AF-01).
   */
  outcome: Exclude<NoteSaveResult['outcome'], 'reloaded'>;
  conflictCopy: string | null;
  /** Whether the sync after saving uploaded it; else it waits for the next one (UC-15 AF-02). */
  synced: boolean;
}

export interface EditNoteOptions {
  /** The note: its path in the vault folder, `.md` optional, in any case. */
  note: string;
  /** Take the new text from this file instead of an editor. */
  from?: string;
  /** Take the new text from standard input instead of an editor. */
  stdin?: boolean;
  /** False with --no-input: never open an editor (FR-CL-10). */
  input: boolean;
}

/** No note of the vault folder has the path given. */
export class NoteNotFoundError extends MosaicError {
  constructor(message: string) {
    super('note-not-found', message);
  }
}

const SET_ONE = 'set one with `mosaic note templates-folder <folder>`';
const GIVE_TEXT = 'give the text with --from <file> or --stdin';

/** The vault's notes over this CLI's data folder; `sync` saves the notes it creates or changes (UC-18, UC-19). */
function notesOver(
  folder: Awaited<ReturnType<Services['openDataFolder']>>,
  sync: Pick<SyncEngine, 'save' | 'rename' | 'item'>,
  items?: RecordStoreSyncItems,
): Notes {
  return new Notes({
    vault: () => Promise.resolve(folder.vault),
    items: () => (items === undefined ? Promise.reject(new Error('Nothing is indexed here.')) : Promise.resolve(items)),
    sync,
    settings: () => Promise.resolve(folder.store),
  });
}

/** The vault's keys must be on this device to write notes: an agent device keeps no personal notes. */
async function requireVault(storage: SecureStorage, action: string): Promise<void> {
  if ((await new VaultKeyStore(storage).load()) === null) {
    if ((await new AgentKeyStore(storage).load()) !== null) {
      throw new AgentDeviceRefusedError(`An agent device cannot ${action}. Use a full device.`);
    }
    throw new VaultLockedError();
  }
}

/**
 * `mosaic note create` (UC-18, FR-CL-02): a note in the vault folder, blank or from a template, named as the app's
 * notes area names it (AF-01), then one sync to upload it. Unreachable, the note stays and waits for the next sync, a
 * warning saying so. An agent device keeps no personal notes: it is refused.
 */
export async function createNote(
  services: Services,
  warn: Warn,
  options: CreateNoteOptions,
): Promise<NoteCreatedReport> {
  const { engine, items, storage, folder, close } = await openSync(services, warn, 'sync notes');
  try {
    await requireVault(storage, 'create notes');
    const created = await notesOver(folder, engine, items)
      .create({ name: options.name, folder: options.folder ?? '', template: options.template })
      .catch((error: unknown) => {
        throw error instanceof TemplatesFolderNotSetError
          ? new TemplatesFolderNotSetError(`No templates folder is set: ${SET_ONE}, or create a blank note.`)
          : error;
      });
    return { ...created, synced: await uploaded(engine, warn, 'created') };
  } finally {
    close();
  }
}

/** The note `given` names: its exact path, else the one path that matches it in any case, `.md` optional. */
async function findNote(vault: VaultStore, given: string): Promise<string> {
  const wanted = given.replace(/\\/gu, '/').replace(/^\/+/u, '');
  const withExtension = /\.md$/iu.test(wanted) ? wanted : `${wanted}.md`;
  const notes = (await vault.list()).map((entry) => entry.path).filter((path) => /\.md$/iu.test(path));
  if (notes.includes(withExtension)) {
    return withExtension;
  }
  const matches = notes.filter((path) => path.toLowerCase() === withExtension.toLowerCase());
  const [match] = matches;
  if (match !== undefined && matches.length === 1) {
    return match;
  }
  throw new NoteNotFoundError(
    matches.length > 1
      ? `Several notes match “${given}” in different case: give the path exactly as it is.`
      : `No note in the vault folder is at “${given}”.`,
  );
}

/**
 * `mosaic note edit` (UC-19 AF-03, FR-CL-02): a note's new text from `$VISUAL` or `$EDITOR` on a private copy, or from
 * `--from <file>` or `--stdin`. It is saved only if its text changed, byte for byte outside what changed (FR-NO-08):
 * line breaks or a BOM the editor changed on its own stay as they were. A change the note had on disk meanwhile is
 * merged, or kept as a conflict copy when it is on the same lines (AF-01). Then one sync uploads it. Without a terminal
 * or with --no-input it needs `--from` or `--stdin` (FR-CL-10). An agent device keeps no personal notes: it is refused.
 */
export async function editNote(services: Services, warn: Warn, options: EditNoteOptions): Promise<NoteEditedReport> {
  const { noteInput, terminal } = services;
  if (options.from !== undefined && options.stdin === true) {
    throw new UsageError('Give the text with either --from <file> or --stdin, not both.');
  }
  const fromEditor = options.from === undefined && options.stdin !== true;
  if (fromEditor && (!options.input || !terminal.interactive)) {
    throw new UsageError(
      `The note's text is missing: without a terminal, or with --no-input, no editor is opened: ${GIVE_TEXT}.`,
    );
  }
  if (fromEditor && noteInput.editor === null) {
    throw new UsageError(`No editor is set: set $VISUAL or $EDITOR, or ${GIVE_TEXT}.`);
  }
  const { engine, items, storage, folder, close } = await openSync(services, warn, 'sync notes');
  try {
    await requireVault(storage, 'edit notes');
    const path = await findNote(folder.vault, options.note);
    const notes = notesOver(folder, engine, items);
    const opened = await notes.open(path);
    const given =
      options.from !== undefined
        ? await noteInput.readFile(options.from)
        : options.stdin === true
          ? await noteInput.readStdin()
          : await noteInput.edit(path, opened.document.bytes);
    const next = opened.document.withTextOf(NoteDocument.decode(given));
    if (next === opened.document) {
      return { itemId: opened.itemId, path, changed: false, outcome: 'unchanged', conflictCopy: null, synced: false };
    }
    const saved = await notes.save({ path, base: opened.document, next });
    return {
      itemId: await items.itemAt(path),
      path,
      changed: saved.outcome !== 'unchanged',
      outcome: saved.outcome === 'reloaded' ? 'unchanged' : saved.outcome,
      conflictCopy: saved.conflictCopy ?? null,
      synced: await uploaded(engine, warn, 'saved'),
    };
  } finally {
    close();
  }
}

/** Syncs once after a note was created or saved: whether it went up, else a warning without its name or text. */
async function uploaded(engine: SyncEngine, warn: Warn, done: 'created' | 'saved'): Promise<boolean> {
  const pending = 'the note waits on this device and uploads at the next sync (`mosaic sync`).';
  try {
    const done = await engine.sync();
    if (done.state.status === 'offline') {
      warn('sync-pending', `The server cannot be reached: ${pending}`);
      return false;
    }
    if (done.state.status !== 'synced' || done.pending > 0) {
      warn('sync-pending', `The sync did not finish: ${pending}`);
      return false;
    }
    return true;
  } catch (error) {
    warn('sync-pending', `${describeError(error).message} The note was ${done}: ${pending}`);
    return false;
  }
}

/** `mosaic note templates` (FR-NO-03): the templates folder and its templates, read from the data folder only. */
export async function noteTemplates(services: Services): Promise<NoteTemplatesReport> {
  const folder = await services.openDataFolder();
  try {
    const templates = await notesOver(folder, NO_SAVE).templates();
    return {
      folder: templates.folder,
      templates: templates.templates.map((template) => template.name),
    };
  } finally {
    folder.close();
  }
}

/** `mosaic note templates-folder <folder>` (UC-18 AF-02): the folder whose notes are this device's templates. */
export async function setTemplatesFolder(services: Services, templatesFolder: string): Promise<TemplatesFolderReport> {
  const folder = await services.openDataFolder();
  try {
    const notes = notesOver(folder, NO_SAVE);
    await notes.setTemplatesFolder(templatesFolder);
    return { folder: (await notes.templatesFolder()) ?? '' };
  } finally {
    folder.close();
  }
}

/** Listing templates and setting their folder save no item. */
const NO_SAVE: Pick<SyncEngine, 'save' | 'rename' | 'item'> = {
  save: () => Promise.reject(new Error('Nothing is saved here.')),
  rename: () => Promise.reject(new Error('Nothing is saved here.')),
  item: () => Promise.resolve(null),
};

export function formatNoteCreated(report: NoteCreatedReport): string {
  return report.synced ? `Created ${report.path} and uploaded it.` : `Created ${report.path}.`;
}

export function formatNoteEdited(report: NoteEditedReport): string {
  if (!report.changed) {
    return `No change to ${report.path}.`;
  }
  const merged = report.outcome === 'merged' ? ', merged with a change found in it' : '';
  const saved = `Saved ${report.path}${merged}${report.synced ? ' and uploaded it' : ''}.`;
  return report.conflictCopy === null
    ? saved
    : `${saved} It had changed on the same lines: that version is ${report.conflictCopy}.`;
}

export function formatNoteTemplates(report: NoteTemplatesReport): string {
  if (report.folder === null) {
    return `No templates folder is set: ${SET_ONE}.`;
  }
  if (report.templates.length === 0) {
    return `${report.folder} holds no templates.`;
  }
  return [`Templates in ${report.folder}:`, ...report.templates.map((name) => `  ${name}`)].join('\n');
}

export function formatTemplatesFolder(report: TemplatesFolderReport): string {
  return `The templates folder is ${report.folder}.`;
}
