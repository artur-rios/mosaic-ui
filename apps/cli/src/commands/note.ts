import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  Notes,
  TemplatesFolderNotSetError,
  VaultKeyStore,
  VaultLockedError,
  type SyncEngine,
} from '@mosaic/core';

import { describeError } from '../output';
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

const SET_ONE = 'set one with `mosaic note templates-folder <folder>`';

/** The vault's notes over this CLI's data folder; `sync` saves the notes it creates (UC-18). */
function notesOver(folder: Awaited<ReturnType<Services['openDataFolder']>>, sync: Pick<SyncEngine, 'save'>): Notes {
  return new Notes({
    vault: () => Promise.resolve(folder.vault),
    items: () => Promise.reject(new Error('The CLI writes no note in place.')),
    sync,
    settings: () => Promise.resolve(folder.store),
  });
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
  const { engine, storage, folder, close } = await openSync(services, warn, 'sync notes');
  try {
    if ((await new VaultKeyStore(storage).load()) === null) {
      if ((await new AgentKeyStore(storage).load()) !== null) {
        throw new AgentDeviceRefusedError('An agent device cannot create notes. Use a full device.');
      }
      throw new VaultLockedError();
    }
    const created = await notesOver(folder, engine)
      .create({ name: options.name, folder: options.folder ?? '', template: options.template })
      .catch((error: unknown) => {
        throw error instanceof TemplatesFolderNotSetError
          ? new TemplatesFolderNotSetError(`No templates folder is set: ${SET_ONE}, or create a blank note.`)
          : error;
      });
    return { ...created, synced: await uploaded(engine, warn) };
  } finally {
    close();
  }
}

/** Syncs once after a note was created: whether it went up, else a warning without the note's name or text. */
async function uploaded(engine: SyncEngine, warn: Warn): Promise<boolean> {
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
    warn('sync-pending', `${describeError(error).message} The note was created: ${pending}`);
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
const NO_SAVE: Pick<SyncEngine, 'save'> = {
  save: () => Promise.reject(new Error('Nothing is saved here.')),
};

export function formatNoteCreated(report: NoteCreatedReport): string {
  return report.synced ? `Created ${report.path} and uploaded it.` : `Created ${report.path}.`;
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
