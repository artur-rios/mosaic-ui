import {
  AccountView,
  AgentDeviceRefusedError,
  AgentKeyStore,
  AttachmentTooLargeError,
  DeviceSessionStore,
  EntryNotFoundError,
  formatBytes,
  isDrawingPath,
  NoteIndex,
  MosaicError,
  mermaidBlocks,
  NoteDocument,
  noteTitle,
  noteForLink,
  parseDrawing,
  Notes,
  RecordStoreAccountCache,
  tagKey,
  TemplatesFolderNotSetError,
  VaultKeyStore,
  VaultLockedError,
  type Backlink,
  type ConflictedFile,
  type DeletedToTrash,
  type MarkedText,
  type NoteSaveResult,
  type NoteSearchResult,
  type OrganizeResult,
  type OutgoingLink,
  type PinnedNote,
  type DeviceSessions,
  type RecordStoreSyncItems,
  type SecureStorage,
  type SyncEngine,
  type TagCount,
  type VaultDrawing,
  type VaultStore,
} from '@mosaic/core';

import { IMAGE_FORMATS, type ImageFormat } from '../drawings/drawing-assets';
import { describeError, UsageError } from '../output';
import type { Services } from '../services';
import { openSync } from './sync';
import { pathOrId, type VaultEntryItem } from './vault-entry';

type Warn = (code: string, message: string) => void;

/** `mosaic note create --json`'s shape: kept within a major version (NFR-24). The note's text is never in it. */
export interface NoteCreatedReport {
  itemId: string;
  /** Where the note is in the vault folder, `/`-separated, with its `.md`. */
  path: string;
  /** Whether the sync after it uploaded it; else it waits on this device for the next one (UC-15 AF-02). */
  synced: boolean;
}

/** `mosaic note attach --json`'s shape: kept within a major version (NFR-24). The file's bytes are never in it. */
export interface NoteAttachedReport {
  /** The attachment's item. */
  itemId: string;
  /** Where the file is in the vault folder, `/`-separated. */
  path: string;
  /** The note it was embedded in. */
  note: string;
  /** The embed added at the note's end: `![[…]]`, by the shortest link that leads to the file. */
  embed: string;
  /** Whether the sync after it uploaded them; else they wait on this device for the next one (UC-15 AF-02). */
  synced: boolean;
}

export interface AttachToNoteOptions {
  /** The note, as `mosaic note edit` takes it. */
  note: string;
  /** The file to add, on this computer. */
  file: string;
}

/** `mosaic note attachments-folder --json`'s shape. */
export interface AttachmentsFolderReport {
  /** The folder files added to notes go to, `/`-separated; `''` is the vault folder's top. */
  folder: string;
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

/** `mosaic drawing create --json`'s shape: kept within a major version (NFR-24). */
export interface DrawingCreatedReport {
  itemId: string;
  /** Where the drawing is in the vault folder, `/`-separated, with its `.excalidraw`. */
  path: string;
  /** Whether the sync after it uploaded it; else it waits on this device for the next one (UC-15 AF-02). */
  synced: boolean;
}

export interface CreateDrawingOptions {
  name: string;
  /** The folder of the vault folder the drawing goes in; none or `''` is its top. */
  folder?: string;
}

/** `mosaic drawing list --json`'s shape: kept within a major version (NFR-24). */
export interface DrawingsReport {
  /** The vault's drawings by path: each one's path, `/`-separated, and its item (null for a file another app wrote). */
  drawings: VaultDrawing[];
}

/** `mosaic drawing export --json`'s shape: kept within a major version (NFR-24). The image's bytes are never in it. */
export interface DrawingExportedReport {
  /** The drawing's path in the vault folder, `/`-separated, with its `.excalidraw`. */
  path: string;
  format: ImageFormat;
  /** Where the image was written on this computer: its full path. */
  output: string;
  /** The image's size, in bytes. */
  bytes: number;
}

export interface ExportDrawingOptions {
  /** The drawing: its path in the vault folder, `.excalidraw` optional, in any case. */
  drawing: string;
  format: ImageFormat;
  /** Where to write the image, relative to the working folder; the drawing's name with the format's extension by default. */
  output?: string;
  /** Replace a file already at the output. */
  force: boolean;
}

/** No drawing of the vault folder has the path given. */
export class DrawingNotFoundError extends MosaicError {
  constructor(message: string) {
    super('drawing-not-found', message);
  }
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

/** `mosaic folder create --json`'s shape: kept within a major version (NFR-24). */
export interface FolderCreatedReport {
  itemId: string;
  /** The folder's path in the vault folder, `/`-separated, its parent spelled as the vault spells it. */
  path: string;
  /** Whether the sync after it uploaded it; else it waits on this device for the next one. */
  synced: boolean;
}

/**
 * `mosaic note rename|move` and `mosaic folder rename|move --json`'s shape: kept within a major version (NFR-24). Paths
 * only, never a note's text.
 */
export interface OrganizedReport {
  /** What was renamed or moved: a note, another file, or a folder. */
  kind: OrganizeResult['kind'];
  from: string;
  to: string;
  /** Every file that moved, by its path before and after; empty when nothing changed. */
  moved: { from: string; to: string }[];
  /** The notes whose links and embeds were rewritten to follow, by their path now. */
  updated: string[];
  /** How many links and embeds were rewritten. */
  links: number;
  /** Whether the sync after it uploaded the change; else it waits on this device for the next one. */
  synced: boolean;
}

/**
 * `mosaic note|drawing|attachment|folder delete --json`'s shape (UC-50): kept within a major version (NFR-24). Paths
 * only, never a note's text.
 */
export interface DeletedReport {
  /** What was deleted: a note, another file (a drawing or an attachment), or a folder. */
  kind: DeletedToTrash['kind'];
  path: string;
  /** When it went to the Trash, ISO 8601: every item it took has this time (UC-51 restores them as one). */
  trashedAt: string;
  /** Every file that went to the Trash, by its path; a folder's contents with it (AF-01). */
  files: string[];
  /** The folders that went with it: the folder deleted, and each folder made in it. */
  folders: string[];
  /** How many pinned notes it released (UC-24 AF-02). */
  unpinned: number;
  /** Whether the sync after it uploaded the deletion; else it waits on this device for the next one. */
  synced: boolean;
}

/** `mosaic note links --json`'s shape: kept within a major version (NFR-24). */
export interface NoteLinksReport {
  /** The note's path in the vault folder, with its `.md`. */
  path: string;
  /**
   * Its links and embeds in order: `path` as written (`''` into the note itself), `target` the vault path it leads to,
   * or null when nothing is there (a note not created yet, UC-21 AF-01), and its `line` from 1.
   */
  links: OutgoingLink[];
}

/** `mosaic note backlinks --json`'s shape: kept within a major version (NFR-24). */
export interface NoteBacklinksReport {
  path: string;
  /** The notes linking to it by path, each link with its line as context (FR-NO-12): the link at `start`..`end`. */
  backlinks: Backlink[];
}

/**
 * `mosaic note search --json`'s shape: kept within a major version (NFR-24). The search typed is not repeated in it, and
 * each result holds only the part of its note around a match.
 */
export interface NoteSearchReport {
  /** The tag searched, as its key (without `#`, lowercased); null for any. */
  tag: string | null;
  /** How many notes match in all; `results` holds the best of them, up to the limit. */
  total: number;
  /**
   * Best first (by path for a tag alone): each note's `path`, its `title` and `context` with their `matches` as
   * `[start, end)` offsets in UTF-16 code units, and the `line` of the context's first match, null when only the name or
   * folder matched.
   */
  results: NoteSearchResult[];
}

/** `mosaic note tags --json`'s shape: kept within a major version (NFR-24). */
export interface NoteTagsReport {
  /** Each tag of the vault's notes, by key, sorted, with how many notes have it. */
  tags: TagCount[];
}

/** `mosaic note pin|unpin --json`'s shape: kept within a major version (NFR-24). The note's text is never in it. */
export interface NotePinnedReport {
  /** The note's item: its pin names it, so the pin follows the note when it is renamed or moved. */
  itemId: string;
  /** The note's path in the vault folder, `/`-separated, with its `.md`. */
  path: string;
  /** Whether the note is pinned now. */
  pinned: boolean;
  /** Whether that changed anything; false when it already was so. */
  changed: boolean;
  /** Whether the sync after it uploaded the change; else it waits on this device for the next one (UC-15 AF-02). */
  synced: boolean;
}

/** `mosaic note conflicts --json`'s shape: kept within a major version (NFR-24). No file's content is ever in it. */
export interface NoteConflictsReport {
  /**
   * The vault's files with conflict copies beside them (UC-16), by path without case: each file's path, its kind (`note`,
   * `drawing` or `attachment`) and its copies, the earliest first, each with its path and the device and the date its
   * name gives.
   */
  files: ConflictedFile[];
}

/** `mosaic note pinned --json`'s shape: kept within a major version (NFR-24). */
export interface PinnedNotesReport {
  /** The pinned notes by title without case, then by path: each note's item, its path, and its name without `.md`. */
  notes: PinnedNote[];
}

export interface SearchNotesOptions {
  /** The words typed: each matches words starting with it, a "quoted phrase" its words in order. */
  query: string;
  /** Only the notes with this tag, or one nested under it; `#` optional, in any case. */
  tag?: string;
  /** How many notes to answer at most, as given on the command line; 50 when not given. */
  limit?: string;
}

const SET_ONE = 'set one with `mosaic note templates-folder <folder>`';
const GIVE_TEXT = 'give the text with --from <file> or --stdin';

/** The vault's notes over this CLI's data folder; `sync` saves the notes it creates or changes (UC-18, UC-19). */
export function notesOver(
  folder: Awaited<ReturnType<Services['openDataFolder']>>,
  sync: Pick<SyncEngine, 'save' | 'rename' | 'item' | 'setTrashed' | 'saveConflictCopy' | 'deletePermanently'>,
  items?: RecordStoreSyncItems,
  itemLimit?: () => Promise<number | null>,
): Notes {
  // The notes' links, tags and text are indexed in the data folder's records: each command finds there what earlier
  // ones indexed, and indexes again only the files that changed since, by size and time (UC-21, UC-22), or all of them
  // when the index is missing.
  let index: Promise<NoteIndex> | null = null;
  return new Notes({
    vault: () => Promise.resolve(folder.vault),
    items: () => (items === undefined ? Promise.reject(new Error('Nothing is indexed here.')) : Promise.resolve(items)),
    sync,
    settings: () => Promise.resolve(folder.store),
    index: () => (index ??= Promise.resolve(new NoteIndex({ vault: folder.vault, store: folder.store }))),
    ...(itemLimit === undefined ? {} : { itemLimit }),
  });
}

/**
 * The account's item limit (UC-23 AF-01): its details read from the server with the device session (UC-07), kept in
 * the data folder as `mosaic account` keeps them, or, when the server cannot be reached or refuses, the ones kept
 * there before; null when none are known, and the server's refusal of the upload says the limit instead.
 */
async function accountItemLimit(
  services: Services,
  storage: SecureStorage,
  sessions: DeviceSessions | null,
  folder: Awaited<ReturnType<Services['openDataFolder']>>,
): Promise<number | null> {
  const { signedIn } = services;
  // A vault kept on this computer (UC-54) has no account, and no item limit.
  if (signedIn === null || sessions === null) {
    return null;
  }
  const view = new AccountView({
    accountId: async () => (await new DeviceSessionStore(storage).load())?.accountId ?? null,
    fetch: () => signedIn(sessions).account(),
    cache: new RecordStoreAccountCache(folder.store),
  });
  // Not known is no reason to stop: the upload's refusal says the limit then.
  await view.load().catch(() => undefined);
  return view.itemLimit();
}

/** The vault's keys must be on this device to write notes: an agent device keeps no personal notes. */
export async function requireVault(storage: SecureStorage, action: string): Promise<void> {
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
  const { engine, items, storage, folder, close } = await openSync(services, warn, 'sync notes', { scan: true });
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

/**
 * `mosaic drawing create` (UC-26 step 1, FR-DG-04, FR-CL-02): an empty Excalidraw drawing in the vault folder, named as
 * a note is (AF-01), then one sync to upload it. Drawing on it is the app's: the CLI does not edit drawings (FR-CL-02).
 * Unreachable, the drawing stays and waits for the next sync, a warning saying so. An agent device keeps no drawings: it
 * is refused.
 */
export async function createDrawing(
  services: Services,
  warn: Warn,
  options: CreateDrawingOptions,
): Promise<DrawingCreatedReport> {
  const { engine, items, storage, folder, close } = await openSync(services, warn, 'sync drawings', { scan: true });
  try {
    await requireVault(storage, 'create drawings');
    const created = await notesOver(folder, engine, items).createDrawing({
      name: options.name,
      folder: options.folder ?? '',
    });
    return { ...created, synced: await uploaded(engine, warn, 'created', 'drawing') };
  } finally {
    close();
  }
}

/** `mosaic note list --json`'s shape (FR-CL-02, UC-70): the vault's notes by path. */
export interface NotesReport {
  notes: { path: string; itemId: string | null; title: string }[];
}

/**
 * `mosaic note list` (FR-CL-02, UC-70): the vault's notes by path, each with its item and title, those in --folder and
 * its subfolders only when given, after one sync; unreachable, as this device holds them, a warning saying so. An agent
 * device keeps no personal notes: it is refused.
 */
export function listNotes(services: Services, warn: Warn, options: { folder?: string }): Promise<NotesReport> {
  const folder = (options.folder ?? '')
    .replace(/\\/gu, '/')
    .replace(/^\/+|\/+$/gu, '')
    .toLowerCase();
  return readingNotes(services, warn, 'read notes', async (notes) => ({
    notes: (await notes.notes()).filter((note) => folder === '' || note.path.toLowerCase().startsWith(`${folder}/`)),
  }));
}

export function formatNotes(report: NotesReport): string {
  return report.notes.length === 0
    ? 'No notes: create one with `mosaic note create <name>`.'
    : report.notes.map((note) => note.path).join('\n');
}

/** `mosaic note show --json`'s shape (FR-CL-02, UC-70): the note's text as its file holds it. */
export interface NoteShownReport {
  itemId: string | null;
  path: string;
  title: string;
  text: string;
}

/**
 * `mosaic note show` (FR-CL-02, UC-70): the text of the note `<note>` names, by its path, `.md` and the case optional,
 * or its id, after one sync; unreachable, as this device holds it, a warning saying so. An agent device keeps no
 * personal notes: it is refused.
 */
export function showNote(services: Services, warn: Warn, options: { note: string }): Promise<NoteShownReport> {
  return readingNotes(services, warn, 'read notes', async (notes, vault, items) => {
    const opened = await notes.open(await findNote(vault, options.note, items));
    return {
      itemId: opened.itemId ?? (await items.itemAt(opened.path)),
      path: opened.path,
      title: noteTitle(opened.path),
      text: opened.document.text,
    };
  });
}

/** The note's text, its one line break at the end left to the terminal. */
export function formatNoteShown(report: NoteShownReport): string {
  return report.text.replace(/\r?\n$/u, '');
}

/** `mosaic drawing list` (FR-CL-02: drawings are listed): the vault's drawings by path, after one sync. Agents refused. */
export async function listDrawings(services: Services, warn: Warn): Promise<DrawingsReport> {
  const { engine, items, storage, folder, close } = await openSync(services, warn, 'sync drawings', { scan: true });
  try {
    await requireVault(storage, 'read drawings');
    await pulled(engine, warn);
    return { drawings: await notesOver(folder, engine, items).drawings() };
  } finally {
    close();
  }
}

/**
 * `mosaic drawing export` (UC-27, FR-DG-08): a drawing of the vault as a PNG or SVG image on this computer, after one
 * sync, so it is the drawing as every device left it. It is drawn as the app's export draws it, light: an SVG with its
 * fonts inlined, a PNG at twice its size. A file that is not a valid drawing is not drawn (UC-26 AF-02), and a file
 * already at the output is replaced only with --force: in both cases nothing is written. An agent device keeps no
 * drawings: it is refused.
 */
export async function exportDrawing(
  services: Services,
  warn: Warn,
  options: ExportDrawingOptions,
): Promise<DrawingExportedReport> {
  const { engine, items, storage, folder, close } = await openSync(services, warn, 'sync drawings', { scan: true });
  try {
    await requireVault(storage, 'export drawings');
    await pulled(engine, warn);
    const path = await findDrawing(await notesOver(folder, NO_SAVE, items).drawings(), options.drawing);
    const scene = parseDrawing(await folder.vault.read(path));
    const image = await services.drawingImages.render(scene, options.format);
    const name = (path.split('/').at(-1) ?? path).replace(/\.excalidraw$/iu, '');
    const output = await services.outputFiles.write(options.output ?? `${name}.${options.format}`, image, {
      force: options.force,
    });
    return { path, format: options.format, output, bytes: image.length };
  } finally {
    close();
  }
}

/** The formats a Mermaid diagram exports to: its image, or its source as it is (`.mmd`). */
export const DIAGRAM_FORMATS = [...IMAGE_FORMATS, 'mmd'] as const;
export type DiagramFormat = (typeof DIAGRAM_FORMATS)[number];

/** `mosaic diagram list --json`'s shape (UC-70): a note's Mermaid diagrams, in order. */
export interface DiagramsReport {
  path: string;
  /** Each diagram's number, the line of its opening fence, and its type, the first word of its text. */
  diagrams: { number: number; line: number; type: string }[];
}

/** `mosaic diagram export --json`'s shape (UC-70): the bytes are never in it. */
export interface DiagramExportedReport {
  path: string;
  number: number;
  format: DiagramFormat;
  /** Where the file was written on this computer: its full path. */
  output: string;
  bytes: number;
}

export interface ExportDiagramOptions {
  /** The note: its path, `.md` and the case optional, or its id. */
  note: string;
  /** Which of its diagrams, from 1; needed when it has more than one. */
  number?: string;
  format: string;
  /** Where to write the file, relative to the working folder; the note's name, its number and the format by default. */
  output?: string;
  force: boolean;
}

/** No Mermaid diagram of the note has the number given, or it has none. */
export class DiagramNotFoundError extends MosaicError {
  constructor(message: string) {
    super('diagram-not-found', message);
  }
}

/** A diagram whose text the renderer cannot draw (UC-27 AF-01): nothing is exported. */
export class DiagramNotDrawnError extends MosaicError {
  constructor(message: string) {
    super('diagram-not-drawn', message);
  }
}

function diagramType(text: string): string {
  const first = text.split('\n').find((line) => line.trim() !== '' && !line.trim().startsWith('%%')) ?? '';
  return first.trim().split(/\s/u, 1)[0] ?? '';
}

/**
 * `mosaic diagram list` (UC-70, FR-CL-02): a note's Mermaid diagrams, its ```mermaid blocks as the app draws them, by
 * number, after one sync. An agent device keeps no personal notes: it is refused.
 */
export function listDiagrams(services: Services, warn: Warn, options: { note: string }): Promise<DiagramsReport> {
  return readingNotes(services, warn, 'read notes', async (notes, vault, items) => {
    const opened = await notes.open(await findNote(vault, options.note, items));
    return {
      path: opened.path,
      diagrams: mermaidBlocks(opened.document.text).map(({ number, line, text }) => ({
        number,
        line,
        type: diagramType(text),
      })),
    };
  });
}

export function formatDiagrams(report: DiagramsReport): string {
  return report.diagrams.length === 0
    ? `${report.path} has no Mermaid diagram.`
    : report.diagrams.map((each) => `${String(each.number)}  line ${String(each.line)}  ${each.type}`).join('\n');
}

/**
 * `mosaic diagram export` (UC-27, FR-DG-07, UC-70): one of a note's Mermaid diagrams as a file on this computer, after one
 * sync: its source as it is (`mmd`), or its image as the app's export draws it, light (`svg`, or `png` at twice its
 * size), drawn inside the executable. A diagram the renderer cannot draw is not exported (AF-01, exit 4), and a file
 * already at the output is replaced only with --force: in both cases nothing is written. An agent device keeps no
 * personal notes: it is refused.
 */
export function exportDiagram(
  services: Services,
  warn: Warn,
  options: ExportDiagramOptions,
): Promise<DiagramExportedReport> {
  const format = DIAGRAM_FORMATS.find((each) => each === options.format.trim().toLowerCase());
  if (format === undefined) {
    return Promise.reject(new UsageError('--format is png, svg or mmd.'));
  }
  const wanted = options.number === undefined ? null : Number(options.number);
  if (wanted !== null && (!Number.isInteger(wanted) || wanted < 1)) {
    return Promise.reject(
      new UsageError('--number is a whole number from 1: `mosaic diagram list <note>` lists them.'),
    );
  }
  return readingNotes(services, warn, 'export diagrams', async (notes, vault, items) => {
    const opened = await notes.open(await findNote(vault, options.note, items));
    const blocks = mermaidBlocks(opened.document.text);
    if (blocks.length === 0) {
      throw new DiagramNotFoundError(`${opened.path} has no Mermaid diagram.`);
    }
    const held = `${opened.path} holds ${plural(blocks.length, 'Mermaid diagram')}`;
    if (wanted === null && blocks.length > 1) {
      throw new DiagramNotFoundError(
        `${held}: pass --number 1 to ${String(blocks.length)} (\`mosaic diagram list\` lists them).`,
      );
    }
    const block = blocks[(wanted ?? 1) - 1];
    if (block === undefined) {
      throw new DiagramNotFoundError(`${held}: there is no diagram ${String(wanted)}.`);
    }
    let bytes: Uint8Array;
    if (format === 'mmd') {
      bytes = new TextEncoder().encode(block.text);
    } else {
      const drawn = await services.diagramImages.render(block.text, format);
      if ('error' in drawn) {
        throw new DiagramNotDrawnError(
          `Diagram ${String(block.number)} of ${opened.path} cannot be drawn, so it cannot be exported: ${drawn.error}`,
        );
      }
      bytes = drawn.image;
    }
    const name = noteTitle(opened.path);
    const fallback = `${name}${blocks.length > 1 ? ` ${String(block.number)}` : ''}.${format}`;
    const output = await services.outputFiles.write(options.output ?? fallback, bytes, { force: options.force });
    return { path: opened.path, number: block.number, format, output, bytes: bytes.length };
  });
}

export function formatDiagramExported(report: DiagramExportedReport): string {
  return `Exported diagram ${String(report.number)} of ${report.path} as ${report.output} (${plural(report.bytes, 'byte')}).`;
}

/**
 * The drawing `given` names among `drawings`: its exact path, else the one that matches it in any case, `.excalidraw`
 * optional; or its id, whole or by at least its first 8 characters (FR-CL-05).
 */
function findDrawing(drawings: readonly { path: string; itemId: string | null }[], given: string): Promise<string> {
  const items = drawings.flatMap(({ path, itemId }) => (itemId === null ? [] : [{ path, itemId }]));
  return pathOrId(given, items, 'drawing', () =>
    Promise.resolve(
      drawingAt(
        drawings.map((drawing) => drawing.path),
        given,
      ),
    ),
  );
}

function drawingAt(drawings: string[], given: string): string {
  const wanted = given.replace(/\\/gu, '/').replace(/^\/+/u, '');
  const withExtension = /\.excalidraw$/iu.test(wanted) ? wanted : `${wanted}.excalidraw`;
  if (drawings.includes(withExtension)) {
    return withExtension;
  }
  const matches = drawings.filter((path) => path.toLowerCase() === withExtension.toLowerCase());
  const [match] = matches;
  if (match !== undefined && matches.length === 1) {
    return match;
  }
  throw new DrawingNotFoundError(
    matches.length > 1
      ? `Several drawings match “${given}” in different case: give the path exactly as it is.`
      : `No drawing in the vault folder is at “${given}”: \`mosaic drawing list\` lists them.`,
  );
}

/** The vault's files that are items, each with its path: what a note, drawing or attachment is found among by its id. */
export interface VaultFiles {
  files(): Promise<VaultEntryItem[]>;
}

/**
 * The note `given` names: its exact path, else the one path that matches it in any case, `.md` optional; or its id,
 * whole or by at least its first 8 characters (FR-CL-05).
 */
export async function findNote(vault: VaultStore, given: string, items: VaultFiles): Promise<string> {
  const notes = (await items.files()).filter((file) => /\.md$/iu.test(file.path));
  return pathOrId(given, notes, 'note', () => noteAt(vault, given));
}

async function noteAt(vault: VaultStore, given: string): Promise<string> {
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
  const { engine, items, storage, folder, close } = await openSync(services, warn, 'sync notes', { scan: true });
  try {
    await requireVault(storage, 'edit notes');
    const path = await findNote(folder.vault, options.note, items);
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

/** `text` with `embed` on a line of its own at its end, in the note's own line breaks. */
function withEmbedAtEnd(text: string, embed: string): string {
  if (text === '') {
    return embed;
  }
  const lineBreak = text.includes('\r\n') ? '\r\n' : '\n';
  return text.endsWith('\n') ? `${text}${embed}${lineBreak}` : `${text}${lineBreak}${embed}`;
}

/**
 * `mosaic note attach <note> <file>` (UC-23, FR-CL-02): copies the file into the attachments folder under a free name
 * (step 2), adds its embed at the note's end (step 3), then syncs once to upload both. A file larger than the account's
 * item limit, read with its details (UC-07) or kept from before, is refused before anything is copied, saying the
 * limit (AF-01). With no limit known (a server that does not say it, nothing kept) the server's refusal of the upload
 * says it: the file stays on this device, not uploaded, and the command fails. Both exit 8. Unreachable, both wait for
 * the next sync, a warning saying so. An agent device keeps no personal notes: refused.
 */
export async function attachToNote(
  services: Services,
  warn: Warn,
  options: AttachToNoteOptions,
): Promise<NoteAttachedReport> {
  const { engine, items, storage, folder, sessions, close } = await openSync(services, warn, 'sync notes', {
    scan: true,
  });
  try {
    await requireVault(storage, 'add files to notes');
    const note = await findNote(folder.vault, options.note, items);
    const name = options.file.replace(/\\/gu, '/').split('/').pop() ?? '';
    const content = await services.noteInput.readFile(options.file);
    const itemLimit = await accountItemLimit(services, storage, sessions, folder);
    const notes = notesOver(folder, engine, items, () => Promise.resolve(itemLimit));
    const added = await notes.addAttachment({ name, content, note }).catch((error: unknown) => {
      throw error instanceof AttachmentTooLargeError
        ? new MosaicError(
            error.code,
            `“${name}” is larger than the item limit (${formatBytes(error.limitBytes)}): it was not added.`,
          )
        : error;
    });
    const opened = await notes.open(note);
    await notes.save({
      path: note,
      base: opened.document,
      next: opened.document.withText(withEmbedAtEnd(opened.document.text, added.embed)),
    });
    // The sync's warnings wait: a file the server refused for its size ends the command instead.
    const warnings: [string, string][] = [];
    const synced = await uploaded(engine, (code, message) => warnings.push([code, message]), 'saved');
    const failure = engine.state.failure;
    if (failure?.reason === 'item-too-large' && failure.itemName === added.path) {
      const limit = typeof failure.itemBytes === 'number' ? ` (${formatBytes(failure.itemBytes)})` : '';
      throw new MosaicError(
        'item-too-large',
        `“${name}” is larger than the item limit${limit}: it stays on this device and is not uploaded.`,
      );
    }
    for (const [code, message] of warnings) {
      warn(code, message);
    }
    return { itemId: added.itemId, path: added.path, note, embed: added.embed, synced };
  } finally {
    close();
  }
}

/** Syncs once after a note was created or saved: whether it went up, else a warning without its name or text. */
export async function uploaded(
  engine: SyncEngine,
  warn: Warn,
  done: 'created' | 'saved' | 'renamed' | 'moved' | 'deleted' | 'restored' | 'added' | 'removed',
  subject:
    | 'note'
    | 'folder'
    | 'pin'
    | 'drawing'
    | 'file'
    | 'project'
    | 'column'
    | 'task'
    | 'issue'
    | 'event'
    | 'subscription'
    | 'session'
    | 'comment'
    | 'milestone'
    | 'view'
    | 'change' = 'note',
): Promise<boolean> {
  const waiting =
    done === 'deleted'
      ? 'the deletion'
      : done === 'restored'
        ? 'the restoring'
        : done === 'removed'
          ? 'the removal'
          : `the ${subject}`;
  const pending = `${waiting} waits on this device and uploads at the next sync (\`mosaic sync\`).`;
  try {
    const done = await engine.sync();
    if (engine.keptOnDevice) {
      // Kept on this computer (UC-54): nothing uploads, and nothing is said of it.
      return false;
    }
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
    warn('sync-pending', `${describeError(error).message} The ${subject} was ${done}: ${pending}`);
    return false;
  }
}

/** Runs one organizing command over an unlocked full device's vault, then `report` syncs once (UC-20). */
async function organizing<T, R>(
  services: Services,
  warn: Warn,
  action: string,
  work: (notes: Notes, vault: VaultStore, items: RecordStoreSyncItems) => Promise<T>,
  report: (result: T, engine: SyncEngine) => Promise<R>,
): Promise<R> {
  const { engine, items, storage, folder, close } = await openSync(services, warn, 'sync notes', { scan: true });
  try {
    await requireVault(storage, action);
    return await report(await work(notesOver(folder, engine, items), folder.vault, items), engine);
  } finally {
    close();
  }
}

/** A rename or move run, then one sync when anything moved. */
function organizedReport(
  services: Services,
  warn: Warn,
  action: string,
  work: (notes: Notes, vault: VaultStore, items: RecordStoreSyncItems) => Promise<OrganizeResult>,
): Promise<OrganizedReport> {
  return organizing(services, warn, action, work, async (result, engine) => {
    const subject =
      result.kind === 'folder'
        ? 'folder'
        : result.kind === 'note'
          ? 'note'
          : isDrawingPath(result.to)
            ? 'drawing'
            : 'file';
    const done = folderOf(result.from) === folderOf(result.to) ? 'renamed' : 'moved';
    return {
      kind: result.kind,
      from: result.from,
      to: result.to,
      moved: result.moved,
      updated: result.updated,
      links: result.links,
      synced: result.moved.length === 0 ? true : await uploaded(engine, warn, done, subject),
    };
  });
}

function folderOf(path: string): string {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
}

/**
 * The folder `given` names, spelled as the vault spells it, or by its id, whole or by at least its first 8 characters
 * (FR-CL-05): one that is a file, or nothing, is not found.
 */
async function findFolder(notes: Notes, given: string, items: RecordStoreSyncItems): Promise<string> {
  return pathOrId(given, await items.folders(), 'folder', () => folderAt(notes, given));
}

async function folderAt(notes: Notes, given: string): Promise<string> {
  const entry = await notes.entry(given).catch((error: unknown) => {
    throw error instanceof EntryNotFoundError
      ? new EntryNotFoundError(`No folder in the vault folder is at “${given}”.`)
      : error;
  });
  if (entry.kind !== 'folder') {
    throw new EntryNotFoundError(`“${given}” is a file, not a folder: use \`mosaic note\` for a note.`);
  }
  return entry.path;
}

/**
 * `mosaic folder create` (UC-20 step 1): an empty folder in the vault folder, its parents made with it, then one sync
 * so the other devices have it while it is empty. AF-01 as for a note's name. An agent device is refused.
 */
export function createFolder(services: Services, warn: Warn, path: string): Promise<FolderCreatedReport> {
  return organizing(
    services,
    warn,
    'create folders',
    (notes) => notes.createFolder(path),
    async (created, engine) => ({ ...created, synced: await uploaded(engine, warn, 'created', 'folder') }),
  );
}

/**
 * `mosaic note rename` (UC-20): a note's new name in its folder, `.md` optional, the same item renamed; every link and
 * embed to it in other notes follows, only their link text changing. Then one sync.
 */
export function renameNote(
  services: Services,
  warn: Warn,
  options: { note: string; name: string },
): Promise<OrganizedReport> {
  return organizedReport(services, warn, 'rename notes', async (notes, vault, items) =>
    notes.rename(await findNote(vault, options.note, items), options.name),
  );
}

/** `mosaic note move` (UC-20): a note into another folder (`/`: the vault's top), made when new; its links follow. */
export function moveNote(
  services: Services,
  warn: Warn,
  options: { note: string; folder: string },
): Promise<OrganizedReport> {
  return organizedReport(services, warn, 'move notes', async (notes, vault, items) =>
    notes.move(await findNote(vault, options.note, items), options.folder),
  );
}

/**
 * `mosaic drawing rename` (UC-20, FR-CL-02): a drawing's new name in its folder, `.excalidraw` added when missing, the
 * same item renamed; every embed of it in the notes follows. Then one sync.
 */
export function renameDrawing(
  services: Services,
  warn: Warn,
  options: { drawing: string; name: string },
): Promise<OrganizedReport> {
  const name = /\.excalidraw$/iu.test(options.name.trim()) ? options.name : `${options.name.trim()}.excalidraw`;
  return organizedReport(services, warn, 'rename drawings', async (notes) =>
    notes.rename(await findDrawing(await notes.drawings(), options.drawing), name),
  );
}

/** `mosaic drawing move` (UC-20, FR-CL-02): a drawing into another folder (`/`: the vault's top); its embeds follow. */
export function moveDrawing(
  services: Services,
  warn: Warn,
  options: { drawing: string; folder: string },
): Promise<OrganizedReport> {
  return organizedReport(services, warn, 'move drawings', async (notes) =>
    notes.move(await findDrawing(await notes.drawings(), options.drawing), options.folder),
  );
}

/** `mosaic attachment rename` (UC-20, FR-CL-02): a file added to notes renamed, its new name taken whole; links follow. */
export function renameAttachment(
  services: Services,
  warn: Warn,
  options: { file: string; name: string },
): Promise<OrganizedReport> {
  return organizedReport(services, warn, 'rename attachments', async (notes, _vault, items) =>
    notes.rename(await findAttachment(notes, options.file, items), options.name),
  );
}

/** `mosaic attachment move` (UC-20, FR-CL-02): a file added to notes into another folder; the links to it follow. */
export function moveAttachment(
  services: Services,
  warn: Warn,
  options: { file: string; folder: string },
): Promise<OrganizedReport> {
  return organizedReport(services, warn, 'move attachments', async (notes, _vault, items) =>
    notes.move(await findAttachment(notes, options.file, items), options.folder),
  );
}

/** `mosaic folder rename` (UC-20): a folder's new name, everything in it moving with it; links to all of it follow. */
export function renameFolder(
  services: Services,
  warn: Warn,
  options: { folder: string; name: string },
): Promise<OrganizedReport> {
  return organizedReport(services, warn, 'rename folders', async (notes, _vault, items) =>
    notes.rename(await findFolder(notes, options.folder, items), options.name),
  );
}

/** `mosaic folder move` (UC-20): a folder into another (`/`: the vault's top); never into itself or inside it (AF-02). */
export function moveFolder(
  services: Services,
  warn: Warn,
  options: { folder: string; to: string },
): Promise<OrganizedReport> {
  return organizedReport(services, warn, 'move folders', async (notes, _vault, items) =>
    notes.move(await findFolder(notes, options.folder, items), options.to),
  );
}

/**
 * A deletion to the Trash (UC-50) of what `find` names, then one sync that uploads every item it took marked trashed.
 * An agent device keeps no personal notes: it is refused before anything is read (AF-05).
 */
function deletedReport(
  services: Services,
  warn: Warn,
  action: string,
  find: (notes: Notes, vault: VaultStore, items: RecordStoreSyncItems) => Promise<string>,
): Promise<DeletedReport> {
  return organizing(
    services,
    warn,
    action,
    async (notes, vault, items) => notes.trash(await find(notes, vault, items)),
    async (result, engine) => ({
      kind: result.kind,
      path: result.path,
      trashedAt: result.trashedAt.toISOString(),
      files: result.files,
      folders: result.folders,
      unpinned: result.unpinned,
      synced: await uploaded(engine, warn, 'deleted', result.kind === 'note' ? 'note' : result.kind),
    }),
  );
}

/**
 * The attachment `given` names: a file of the vault that is neither a note nor a drawing, its path in any case, or its
 * id, whole or by at least its first 8 characters (FR-CL-05).
 */
async function findAttachment(notes: Notes, given: string, items: VaultFiles): Promise<string> {
  const attachments = (await items.files()).filter((file) => !/\.md$/iu.test(file.path) && !isDrawingPath(file.path));
  return pathOrId(given, attachments, 'attachment', () => attachmentAt(notes, given));
}

async function attachmentAt(notes: Notes, given: string): Promise<string> {
  const notFound = new EntryNotFoundError(`No attachment in the vault folder is at “${given}”.`);
  const entry = await notes.entry(given).catch((error: unknown) => {
    throw error instanceof EntryNotFoundError ? notFound : error;
  });
  if (entry.kind !== 'file' || isDrawingPath(entry.path)) {
    throw new EntryNotFoundError(
      `“${given}” is a ${entry.kind === 'file' ? 'drawing' : entry.kind}, not an attachment: use \`mosaic ${
        entry.kind === 'file' ? 'drawing' : entry.kind
      } delete\`.`,
    );
  }
  return entry.path;
}

/**
 * `mosaic note delete` (UC-50, FR-CL-02): a note to the Trash, its file out of the vault folder into the data folder's
 * Trash area, its pin released; links to it stay as written and lead nowhere. No confirmation: the Trash is the undo.
 */
export function deleteNote(services: Services, warn: Warn, options: { note: string }): Promise<DeletedReport> {
  return deletedReport(services, warn, 'delete notes', (_notes, vault, items) => findNote(vault, options.note, items));
}

/** `mosaic drawing delete` (UC-50): a drawing to the Trash, by its path, `.excalidraw` and the case optional. */
export function deleteDrawing(services: Services, warn: Warn, options: { drawing: string }): Promise<DeletedReport> {
  return deletedReport(services, warn, 'delete drawings', async (notes) =>
    findDrawing(await notes.drawings(), options.drawing),
  );
}

/** `mosaic attachment delete` (UC-50): a file added to notes (an image, a PDF, any other file) to the Trash. */
export function deleteAttachment(services: Services, warn: Warn, options: { file: string }): Promise<DeletedReport> {
  return deletedReport(services, warn, 'delete attachments', (notes, _vault, items) =>
    findAttachment(notes, options.file, items),
  );
}

/** `mosaic folder delete` (UC-50 AF-01): a folder and everything in it to the Trash, as one entry there. */
export function deleteFolder(services: Services, warn: Warn, options: { folder: string }): Promise<DeletedReport> {
  return deletedReport(services, warn, 'delete folders', (notes, _vault, items) =>
    findFolder(notes, options.folder, items),
  );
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

/** `mosaic note attachments-folder <folder>` (UC-23 step 2): where files added to notes go on this device. */
export async function setAttachmentsFolder(
  services: Services,
  attachmentsFolder: string,
): Promise<AttachmentsFolderReport> {
  const folder = await services.openDataFolder();
  try {
    const notes = notesOver(folder, NO_SAVE);
    await notes.setAttachmentsFolder(attachmentsFolder);
    return { folder: await notes.attachmentsFolder() };
  } finally {
    folder.close();
  }
}

/**
 * Syncs once before a note's links are read, so they are the vault's as every device left it. Unreachable, they are
 * read as this device last synced them, a warning saying so without naming any note.
 */
async function pulled(engine: SyncEngine, warn: Warn): Promise<void> {
  const stale = 'they are as this device last synced them.';
  const done = await engine.sync();
  if (done.state.status === 'offline') {
    warn('notes-out-of-date', `The server cannot be reached: ${stale}`);
  } else if (done.state.status !== 'synced') {
    warn('notes-out-of-date', `The sync did not finish: ${stale}`);
  }
}

/** Reads the vault's notes over an unlocked full device's vault, after one sync. */
async function readingNotes<R>(
  services: Services,
  warn: Warn,
  action: string,
  read: (notes: Notes, vault: VaultStore, items: RecordStoreSyncItems) => Promise<R>,
): Promise<R> {
  const { engine, items, storage, folder, close } = await openSync(services, warn, 'sync notes', { scan: true });
  try {
    await requireVault(storage, action);
    await pulled(engine, warn);
    return await read(notesOver(folder, NO_SAVE, items), folder.vault, items);
  } finally {
    close();
  }
}

/** Reads a note's links over an unlocked full device's vault, after one sync. */
function readingLinks<R>(
  services: Services,
  warn: Warn,
  given: string,
  read: (notes: Notes, path: string) => Promise<R>,
): Promise<R> {
  return readingNotes(services, warn, 'read notes', async (notes, vault, items) =>
    read(notes, await findNote(vault, given, items)),
  );
}

/** The `--limit` given: a whole number from 1. */
function limitOf(given: string | undefined): number | undefined {
  if (given === undefined) {
    return undefined;
  }
  const limit = Number(given);
  if (!/^\d+$/u.test(given.trim()) || !Number.isSafeInteger(limit) || limit < 1) {
    throw new UsageError('--limit takes a whole number of notes, 1 or more.');
  }
  return limit;
}

/**
 * `mosaic note search [words...] [--tag]` (UC-22, FR-NO-14): the notes matching the words, best first, each with the
 * part of its text around a match; with `--tag`, only those with the tag (FR-NO-13), and with a tag alone every note
 * that has it. Words match the start of words, in any case and with or without accents. Read after one sync, from the
 * note index kept in the data folder. An agent device keeps no personal notes: it is refused.
 */
export async function searchNotes(
  services: Services,
  warn: Warn,
  options: SearchNotesOptions,
): Promise<NoteSearchReport> {
  const key = tagKey(options.tag ?? '');
  const tag = key === '' ? null : key;
  if (options.query.trim() === '' && tag === null) {
    throw new UsageError('Give the words to search for, or a tag with --tag <tag>.');
  }
  const limit = limitOf(options.limit);
  return readingNotes(services, warn, 'search notes', async (notes) => {
    const found = await notes.search(options.query, {
      ...(tag === null ? {} : { tag }),
      ...(limit === undefined ? {} : { limit }),
    });
    return { tag, total: found.total, results: found.results };
  });
}

/** `mosaic note tags` (UC-22, FR-NO-13): the tags of the vault's notes, each with its notes counted, after one sync. */
export function noteTags(services: Services, warn: Warn): Promise<NoteTagsReport> {
  return readingNotes(services, warn, 'read notes', async (notes) => ({ tags: await notes.tags() }));
}

/**
 * `mosaic note links <note>` (UC-21): a note's links and embeds, in order, each with where it leads in the vault or
 * that nothing is there. Read after one sync, from the note index. An agent device keeps no personal notes: refused.
 */
export function noteLinks(services: Services, warn: Warn, given: string): Promise<NoteLinksReport> {
  return readingLinks(services, warn, given, async (notes, path) => ({ path, links: await notes.links(path) }));
}

/**
 * `mosaic note backlinks <note>` (UC-21, FR-NO-12): the notes linking to a note, each link with its line as context.
 * Read after one sync, from the note index. An agent device is refused.
 */
export function noteBacklinks(services: Services, warn: Warn, given: string): Promise<NoteBacklinksReport> {
  return readingLinks(services, warn, given, async (notes, path) => ({ path, backlinks: await notes.backlinks(path) }));
}

/**
 * `mosaic note pin|unpin <note>` (UC-24, FR-CL-02): pins or unpins a note, as asked, then syncs once to upload it. It
 * downloads the other devices' changes first, so it acts on the pin as they left it: a note already as asked is left so
 * (`changed: false`), which makes the command safe to repeat. Unreachable, it acts on this device's copy and the change
 * waits for the next sync, a warning saying so. An agent device keeps no personal notes: it is refused.
 */
export async function pinNote(
  services: Services,
  warn: Warn,
  options: { note: string; pinned: boolean },
): Promise<NotePinnedReport> {
  const { engine, items, storage, folder, close } = await openSync(services, warn, 'sync notes', { scan: true });
  try {
    await requireVault(storage, options.pinned ? 'pin notes' : 'unpin notes');
    await engine.pull();
    const path = await findNote(folder.vault, options.note, items);
    const change = await notesOver(folder, engine, items).setPinned(path, options.pinned);
    return { ...change, synced: await uploaded(engine, warn, 'saved', 'pin') };
  } finally {
    close();
  }
}

/**
 * `mosaic note pinned` (UC-24): the pinned notes by title, after one sync, as the Today dashboard will list them (UC-38).
 * The pins of notes deleted since, on any device or by another app, are released first (AF-02) and that uploaded.
 * An agent device is refused.
 */
export async function pinnedNotes(services: Services, warn: Warn): Promise<PinnedNotesReport> {
  const { engine, items, storage, folder, close } = await openSync(services, warn, 'sync notes', { scan: true });
  try {
    await requireVault(storage, 'read notes');
    await pulled(engine, warn);
    const notes = notesOver(folder, engine, items);
    await notes.reconcilePins();
    if ((await items.countPending()) > 0) {
      // A release that cannot go up now waits for the next sync: the list is right on this device meanwhile.
      await engine.sync();
    }
    return { notes: await notes.pinnedNotes() };
  } finally {
    close();
  }
}

/**
 * `mosaic note conflicts` (UC-16, FR-CL-02): the vault's notes, drawings and attachments with conflict copies beside
 * them, after one sync, which makes the copies of the changes it merges. A copy is an ordinary file: it is compared with
 * its file in an editor, and deleted to the Trash with `mosaic note delete` (`drawing delete`, `attachment delete`),
 * which clears the file's mark on every device once none is left. An agent device keeps no personal notes: it is refused.
 */
export function noteConflicts(services: Services, warn: Warn): Promise<NoteConflictsReport> {
  return readingNotes(services, warn, 'read notes', async (notes) => ({ files: await notes.conflicts() }));
}

/** Listing templates and setting their folder save no item. */
const NO_SAVE: Pick<SyncEngine, 'save' | 'rename' | 'item' | 'setTrashed' | 'saveConflictCopy' | 'deletePermanently'> =
  {
    save: () => Promise.reject(new Error('Nothing is saved here.')),
    deletePermanently: () => Promise.reject(new Error('Nothing is saved here.')),
    saveConflictCopy: () => Promise.reject(new Error('Nothing is saved here.')),
    rename: () => Promise.reject(new Error('Nothing is saved here.')),
    setTrashed: () => Promise.reject(new Error('Nothing is saved here.')),
    item: () => Promise.resolve(null),
  };

export function formatNotePinned(report: NotePinnedReport): string {
  if (!report.changed) {
    return `${report.path} was ${report.pinned ? 'already' : 'not'} pinned.`;
  }
  const done = `${report.pinned ? 'Pinned' : 'Unpinned'} ${report.path}`;
  return report.synced ? `${done} and uploaded the ${report.pinned ? 'pin' : 'change'}.` : `${done}.`;
}

export function formatNoteConflicts(report: NoteConflictsReport): string {
  if (report.files.length === 0) {
    return 'No note, drawing or file has a conflict copy.';
  }
  return [
    'Files with conflict copies:',
    ...report.files.flatMap((file) => [`  ${file.path}`, ...file.copies.map((copy) => `    ${copy.path}`)]),
    "Once resolved, delete a copy with `mosaic note delete <copy>` (a drawing's or a file's with `mosaic drawing",
    'delete` or `mosaic attachment delete`).',
  ].join('\n');
}

export function formatPinnedNotes(report: PinnedNotesReport): string {
  if (report.notes.length === 0) {
    return 'No note is pinned: pin one with `mosaic note pin <note>`.';
  }
  return ['Pinned notes:', ...report.notes.map((note) => `  ${note.path}`)].join('\n');
}

export function formatNoteCreated(report: NoteCreatedReport): string {
  return report.synced ? `Created ${report.path} and uploaded it.` : `Created ${report.path}.`;
}

export function formatDrawingCreated(report: DrawingCreatedReport): string {
  const done = report.synced ? `Created ${report.path} and uploaded it.` : `Created ${report.path}.`;
  return `${done} Open it in the app to draw: drawings are not edited in a terminal.`;
}

export function formatDrawingExported(report: DrawingExportedReport): string {
  return `Exported ${report.path} as ${report.format.toUpperCase()} to ${report.output}.`;
}

export function formatDrawings(report: DrawingsReport): string {
  if (report.drawings.length === 0) {
    return 'The vault has no drawing: make one with `mosaic drawing create <name>`.';
  }
  return ['Drawings:', ...report.drawings.map((drawing) => `  ${drawing.path}`)].join('\n');
}

export function formatNoteAttached(report: NoteAttachedReport): string {
  const added = `Added ${report.path} to ${report.note} as ${report.embed}`;
  return report.synced ? `${added} and uploaded them.` : `${added}.`;
}

export function formatAttachmentsFolder(report: AttachmentsFolderReport): string {
  return report.folder === ''
    ? 'Files added to notes go to the top of the vault folder.'
    : `Files added to notes go to ${report.folder}.`;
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

export function formatFolderCreated(report: FolderCreatedReport): string {
  return report.synced ? `Created the folder ${report.path} and uploaded it.` : `Created the folder ${report.path}.`;
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

export function formatOrganized(report: OrganizedReport): string {
  const verb = folderOf(report.from) === folderOf(report.to) ? 'Renamed' : 'Moved';
  const done = `${verb} ${report.from} to ${report.to}${report.synced ? ' and uploaded it' : ''}.`;
  return report.links === 0
    ? done
    : `${done} ${plural(report.links, 'link')} updated in ${plural(report.updated.length, 'note')}.`;
}

export function formatDeleted(report: DeletedReport): string {
  const uploadedIt = report.synced ? ' and uploaded the change' : '';
  let done = `Moved ${report.path} to the Trash${uploadedIt}.`;
  if (report.kind === 'folder') {
    const inside = [
      ...(report.files.length > 0 ? [plural(report.files.length, 'file')] : []),
      ...(report.folders.length > 1 ? [plural(report.folders.length - 1, 'folder')] : []),
    ];
    done =
      inside.length === 0
        ? `Moved the folder ${report.path} to the Trash${uploadedIt}.`
        : `Moved the folder ${report.path} to the Trash with ${inside.join(' and ')} in it${report.synced ? ', and uploaded the change' : ''}.`;
  }
  if (report.unpinned === 0) {
    return done;
  }
  if (report.unpinned === 1) {
    return report.kind === 'folder' ? `${done} 1 pin was released.` : `${done} Its pin was released.`;
  }
  return `${done} ${String(report.unpinned)} pins were released.`;
}

/** Where a link leads, as `formatNoteLinks` says it. */
function leadsTo(link: OutgoingLink, source: string): string {
  const subpath = link.subpath ?? '';
  const where = link.target === null ? `${link.path}${subpath}` : `${link.target}${subpath}`;
  const notes = [
    ...(link.embed ? ['embed'] : []),
    ...(link.target === null ? [noteForLink(link.path, source) === null ? 'not in the vault' : 'no note yet'] : []),
  ];
  return notes.length === 0 ? where : `${where} (${notes.join(', ')})`;
}

export function formatNoteLinks(report: NoteLinksReport): string {
  if (report.links.length === 0) {
    return `${report.path} links to nothing.`;
  }
  return [
    `${report.path} has ${plural(report.links.length, 'link')}:`,
    ...report.links.map(
      (link) => `  line ${String(link.line)}: ${link.path === '' ? (link.subpath ?? '') : leadsTo(link, report.path)}`,
    ),
  ].join('\n');
}

export function formatNoteBacklinks(report: NoteBacklinksReport): string {
  const count = report.backlinks.length;
  if (count === 0) {
    return `No note links to ${report.path}.`;
  }
  return [
    `${plural(count, 'note')} ${count === 1 ? 'links' : 'link'} to ${report.path}:`,
    ...report.backlinks.flatMap((backlink) => [
      backlink.source,
      ...backlink.links.map((link) => `  line ${String(link.context.line)}: ${link.context.text}`),
    ]),
  ].join('\n');
}

/** Text with its matches in bold, as Markdown writes it. */
function bold(text: MarkedText): string {
  let marked = '';
  let at = 0;
  for (const match of text.matches) {
    marked += `${text.text.slice(at, match.start)}**${text.text.slice(match.start, match.end)}**`;
    at = match.end;
  }
  return marked + text.text.slice(at);
}

export function formatNoteSearch(report: NoteSearchReport): string {
  const tag = report.tag === null ? '' : ` with #${report.tag}`;
  if (report.total === 0) {
    return `No notes match${tag}.`;
  }
  const count = report.total === 1 ? '1 note matches' : `${String(report.total)} notes match`;
  const shown =
    report.results.length < report.total ? `, the first ${String(report.results.length)} shown (see --limit)` : '';
  return [
    `${count}${tag}${shown}:`,
    ...report.results.flatMap((result) => [
      result.path,
      ...(result.context.text === ''
        ? []
        : [`  ${result.line === null ? '' : `line ${String(result.line)}: `}${bold(result.context)}`]),
    ]),
  ].join('\n');
}

export function formatNoteTags(report: NoteTagsReport): string {
  if (report.tags.length === 0) {
    return 'No note has a tag.';
  }
  return [
    `${plural(report.tags.length, 'tag')}:`,
    ...report.tags.map((tag) => `  #${tag.tag} (${plural(tag.notes, 'note')})`),
  ].join('\n');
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
