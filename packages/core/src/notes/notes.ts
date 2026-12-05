import { eq } from 'drizzle-orm';

import { MosaicError } from '../errors';
import type { RecordStore } from '../storage/record-store';
import { appSetting } from '../storage/schema';
import type { VaultStore } from '../storage/vault-store';
import type { SyncEngine } from '../sync/sync-engine';
import type { RecordStoreSyncItems } from '../sync/sync-items';
import {
  checkFolderPath,
  checkNoteName,
  FolderNameInvalidError,
  isNotePath,
  noteTitle,
  sameEntryName,
} from './entry-names';

/** A file of the vault as the file tree shows it: a note by its name without `.md`, any other file by its name. */
export interface VaultTreeFile {
  name: string;
  path: string;
  /** Whether it is a note: a Markdown file, which opens for writing. */
  note: boolean;
}

/** A folder of the vault and what it holds, folders first, each sorted by name without case. */
export interface VaultTreeFolder {
  /** Its name; `''` for the vault's root. */
  name: string;
  /** Its vault path; `''` for the vault's root. */
  path: string;
  folders: VaultTreeFolder[];
  files: VaultTreeFile[];
}

/** A template: a note of the templates folder (FR-NO-03), named by its path in that folder without `.md`. */
export interface NoteTemplate {
  name: string;
  path: string;
}

export interface NoteTemplates {
  /** The templates folder; null when none is set (UC-18 AF-02). */
  folder: string | null;
  templates: NoteTemplate[];
}

export interface CreateNoteInput {
  /** The note's name, with or without `.md`. */
  name: string;
  /** The folder it goes in, as a vault path; `''` (or `/`) for the vault's root. A folder that does not exist is made. */
  folder: string;
  /** The template whose content the note starts with, by its name in the templates folder; a blank note without one. */
  template?: string;
}

export interface CreatedNote {
  itemId: string;
  path: string;
}

/** UC-18 AF-02: a template was asked for, but no templates folder is set. */
export class TemplatesFolderNotSetError extends MosaicError {
  constructor(message = 'No templates folder is set: choose one, or create a blank note.') {
    super('templates-folder-not-set', message);
  }
}

/** The template asked for is not a note of the templates folder. */
export class TemplateNotFoundError extends MosaicError {
  constructor() {
    super('template-not-found', 'The templates folder holds no such template.');
  }
}

/** The device setting that names the templates folder (FR-NO-03): this device's own, like the writing mode (FR-NO-07). */
export const TEMPLATES_FOLDER_KEY = 'notes.templates-folder';

export interface NotesOptions {
  /** The vault folder (UC-18: the platform's, until UC-54 lets the User choose). */
  vault: () => Promise<VaultStore>;
  /** The vault index, which says which item a file is. */
  items: () => Promise<Pick<RecordStoreSyncItems, 'itemAt'>>;
  /** Saving a note's change, which writes its file and queues its upload (UC-15). */
  sync: Pick<SyncEngine, 'save'>;
  /** The device's settings, where the templates folder is kept. */
  settings: () => Promise<RecordStore>;
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** Whether a vault path is shown: not a hidden file or folder (`.obsidian/…`), which other apps keep for themselves. */
function isShown(path: string): boolean {
  return !path.split('/').some((segment) => segment.startsWith('.'));
}

function byName(a: { name: string }, b: { name: string }): number {
  const left = a.name.toLowerCase();
  const right = b.name.toLowerCase();
  return left < right ? -1 : left > right ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function sortTree(folder: VaultTreeFolder): VaultTreeFolder {
  return { ...folder, folders: folder.folders.map(sortTree).sort(byName), files: [...folder.files].sort(byName) };
}

/** The tree of the vault's files from their paths: the folders exist while a file is in them. */
export function vaultTree(paths: readonly string[]): VaultTreeFolder {
  const root: VaultTreeFolder = { name: '', path: '', folders: [], files: [] };
  for (const path of paths.filter(isShown)) {
    const segments = path.split('/');
    const name = segments.pop() ?? '';
    let folder = root;
    for (const segment of segments) {
      const childPath = folder.path === '' ? segment : `${folder.path}/${segment}`;
      let child = folder.folders.find((each) => each.name === segment);
      if (child === undefined) {
        child = { name: segment, path: childPath, folders: [], files: [] };
        folder.folders.push(child);
      }
      folder = child;
    }
    folder.files.push({ name: isNotePath(name) ? noteTitle(name) : name, path, note: isNotePath(name) });
  }
  return sortTree(root);
}

/** The names directly in `folder` (`''`: the root), files and folders, among the vault's `paths`. */
function namesIn(folder: string, paths: readonly string[]): string[] {
  const prefix = folder === '' ? '' : `${folder}/`;
  const names = new Set<string>();
  for (const path of paths) {
    if (path.startsWith(prefix)) {
      names.add(path.slice(prefix.length).split('/')[0] ?? '');
    }
  }
  return [...names];
}

/**
 * The vault's notes (UC-18): the file tree, creating a note in a folder, blank or from a template, and, until the editor
 * of UC-19, reading and writing a note's text. A note is a Markdown file of the vault folder that syncs as an item of
 * kind `note`, named by its path, encrypted with the personal content key.
 */
export class Notes {
  constructor(private readonly options: NotesOptions) {}

  /** The vault folder's files as a tree (FR-NO-09), hidden files left out. */
  async tree(): Promise<VaultTreeFolder> {
    const vault = await this.options.vault();
    return vaultTree((await vault.list()).map((entry) => entry.path));
  }

  /**
   * Creates a note (UC-18 steps 2 and 3, FR-NO-01, FR-NO-02): checks its name and its folder (AF-01), copies the
   * template's content when one is named (AF-02 when no templates folder is set), writes the file and queues its upload.
   * Answers the note's item and path.
   */
  async create({ name, folder, template }: CreateNoteInput): Promise<CreatedNote> {
    const vault = await this.options.vault();
    const paths = (await vault.list()).map((entry) => entry.path);
    const target = this.resolveFolder(checkFolderPath(folder), paths);
    const fileName = checkNoteName(name, namesIn(target, paths));
    const body = template === undefined ? new Uint8Array() : await this.templateContent(vault, template);
    const path = target === '' ? fileName : `${target}/${fileName}`;
    const item = await this.options.sync.save({ kind: 'note', name: path, body });
    return { itemId: item.itemId, path };
  }

  /** A note's text. */
  async read(path: string): Promise<string> {
    return decoder.decode(await (await this.options.vault()).read(path));
  }

  /**
   * Saves a note's text and queues its upload: the plain editor's save until UC-19. A file another app wrote becomes an
   * item where it is.
   */
  async write(path: string, text: string): Promise<void> {
    const body = encoder.encode(text);
    const itemId = await (await this.options.items()).itemAt(path);
    if (itemId === null) {
      // Written first, so the index takes the file in place rather than moving it aside as someone else's.
      await (await this.options.vault()).write(path, body);
    }
    await this.options.sync.save({ ...(itemId === null ? {} : { itemId }), kind: 'note', name: path, body });
  }

  /** The templates folder, or null when none is set. */
  async templatesFolder(): Promise<string | null> {
    const store = await this.options.settings();
    const rows = await store.db
      .select({ value: appSetting.value })
      .from(appSetting)
      .where(eq(appSetting.key, TEMPLATES_FOLDER_KEY))
      .limit(1);
    return rows[0]?.value ?? null;
  }

  /** Sets the templates folder (AF-02), or clears it with null. The vault's root cannot be it. */
  async setTemplatesFolder(folder: string | null): Promise<void> {
    const store = await this.options.settings();
    if (folder === null) {
      await store.db.delete(appSetting).where(eq(appSetting.key, TEMPLATES_FOLDER_KEY));
      return;
    }
    const path = checkFolderPath(folder);
    if (path === '') {
      throw new FolderNameInvalidError('empty');
    }
    await store.db
      .insert(appSetting)
      .values({ key: TEMPLATES_FOLDER_KEY, value: path })
      .onConflictDoUpdate({ target: appSetting.key, set: { value: path } });
  }

  /** The templates folder and its notes, at any depth (FR-NO-03). */
  async templates(): Promise<NoteTemplates> {
    const folder = await this.templatesFolder();
    if (folder === null) {
      return { folder: null, templates: [] };
    }
    const entries = await (await this.options.vault()).list(folder);
    const templates = entries
      .map((entry) => entry.path)
      .filter((path) => isNotePath(path) && isShown(path))
      .map((path) => ({ name: path.slice(folder.length + 1, -'.md'.length), path }))
      .sort(byName);
    return { folder, templates };
  }

  private async templateContent(vault: VaultStore, name: string): Promise<Uint8Array> {
    const { folder, templates } = await this.templates();
    if (folder === null) {
      throw new TemplatesFolderNotSetError();
    }
    const template = templates.find((each) => sameEntryName(each.name, name));
    if (template === undefined) {
      throw new TemplateNotFoundError();
    }
    return vault.read(template.path);
  }

  /**
   * The folder a note goes in, spelled as the vault already spells it: a folder typed in another case is the one that
   * exists, since every platform must see them as one (FR-NO-17). A file where a folder would go makes it taken.
   */
  private resolveFolder(folder: string, paths: readonly string[]): string {
    if (folder === '') {
      return '';
    }
    let resolved = '';
    for (const segment of folder.split('/')) {
      const prefix = resolved === '' ? '' : `${resolved}/`;
      const existing = namesIn(resolved, paths).find((name) => sameEntryName(name, segment));
      if (existing !== undefined && paths.includes(`${prefix}${existing}`)) {
        throw new FolderNameInvalidError('taken');
      }
      resolved = `${prefix}${existing ?? segment}`;
    }
    return resolved;
  }
}
