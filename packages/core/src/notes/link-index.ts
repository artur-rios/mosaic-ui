import { and, eq, inArray, notInArray } from 'drizzle-orm';

import { VaultFileNotFoundError } from '../storage/errors';
import type { RecordStore } from '../storage/record-store';
import { noteLink, noteLinkFile } from '../storage/schema';
import type { VaultEntry, VaultStore } from '../storage/vault-store';
import { isNotePath } from './entry-names';
import {
  fileNameKeys,
  linkContext,
  linkNameKey,
  LinkTargets,
  parseLinks,
  type LinkContext,
  type NoteLink,
} from './links';
import { NoteDocument } from './note-document';
import { isShownPath } from './organize';

// The link index (UC-21, the System Requirements Document's §4.15 NoteLink): every link and embed of the vault's notes,
// with the file each leads to, so a note's backlinks (FR-NO-12) and the notes a rename must look at (UC-20) are found
// without reading the whole vault. It follows the files, never the other way round: the vault the app writes through
// reports each path it changes (`watchedVault`), the files' size and change time say what another app changed since
// the index last read them, and an empty index is a missing one, rebuilt from the files (FR-NO-19).
//
// Resolution is by name (Obsidian's), so a file that comes, goes or moves can change where other notes' links lead: the
// links whose target bears one of its names are resolved again.

/** A link of a note, as `mosaic note links` and the editor read it. */
export interface OutgoingLink {
  syntax: NoteLink['syntax'];
  embed: boolean;
  /** Its path as written; `''` for one into the note itself. */
  path: string;
  subpath: string | null;
  display: string | null;
  /** The vault path of the file it leads to; null when none does (a missing note, AF-01). */
  target: string | null;
  /** Its line in the note, from 1. */
  line: number;
}

/** One link to a note from another, with its context (FR-NO-12). */
export interface BacklinkMention {
  embed: boolean;
  subpath: string | null;
  display: string | null;
  context: LinkContext;
}

/** A note linking to another, and its links there, in order. */
export interface Backlink {
  source: string;
  links: BacklinkMention[];
}

export interface LinkIndexOptions {
  /** The vault folder, read as it is: the index never writes to it. */
  vault: VaultStore;
  /** The device's records, where the index is kept. */
  store: RecordStore;
  /**
   * When given, a reported change is indexed soon after, in the background, and the listeners are told (the app's
   * backlinks follow it). Without one, changes are indexed when the index is next asked (the CLI).
   */
  schedule?: (run: () => void) => void;
}

/** How many rows one statement inserts: within SQLite's bound parameters. */
const ROWS_PER_INSERT = 100;
/** How many values one `IN (…)` holds. */
const VALUES_PER_QUERY = 500;

function chunks<T>(values: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < values.length; start += size) {
    result.push(values.slice(start, start + size));
  }
  return result;
}

function byPath(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The vault store `vault` as the app writes through it, telling `onChange` the paths each write, move or deletion
 * touched, once it is done: how the link index hears about every change this device makes.
 */
export function watchedVault(vault: VaultStore, onChange: (paths: readonly string[]) => void): VaultStore {
  return {
    read: (path) => vault.read(path),
    list: (folder) => vault.list(folder),
    stat: (path) => vault.stat(path),
    makeFolder: (path) => vault.makeFolder(path),
    removeFolder: (path) => vault.removeFolder(path),
    async write(path, content) {
      await vault.write(path, content);
      onChange([path]);
    },
    async move(from, to) {
      await vault.move(from, to);
      onChange([from, to]);
    },
    async delete(path) {
      const deleted = await vault.delete(path);
      if (deleted) {
        onChange([path]);
      }
      return deleted;
    },
  };
}

/**
 * The index of the vault's links (UC-21 step 2). One operation runs at a time; each query first takes in what changed:
 * on its first use, everything the files say differs from what was indexed (or the whole vault, when nothing was), then
 * every path reported since.
 */
export class LinkIndex {
  private readonly vault: VaultStore;
  private readonly store: RecordStore;
  private queue: Promise<unknown> = Promise.resolve();
  private loaded = false;
  /** The shown files of the vault, as the index last saw them. */
  private files = new Set<string>();
  private targetsCache: LinkTargets | null = null;
  /** The paths reported changed and not indexed yet. */
  private readonly dirty = new Set<string>();
  private scheduled = false;
  private readonly listeners = new Set<(paths: readonly string[]) => void>();

  constructor(private readonly options: LinkIndexOptions) {
    this.vault = options.vault;
    this.store = options.store;
  }

  /** Takes note that the files at `paths` changed (written, moved, deleted), to be indexed before the next query. */
  changed(paths: readonly string[]): void {
    for (const path of paths) {
      this.dirty.add(path);
    }
    const { schedule } = this.options;
    if (schedule !== undefined && !this.scheduled) {
      this.scheduled = true;
      schedule(() => {
        this.scheduled = false;
        // A failure is left for the next query, which reads the index again from the files.
        this.idle().catch(() => undefined);
      });
    }
  }

  /** Calls `listener` with the paths of each batch of changes indexed; answers how to stop. */
  onChange(listener: (paths: readonly string[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Indexes what changed: settles every change reported so far. */
  idle(): Promise<void> {
    return this.serial(() => this.settle());
  }

  /**
   * Compares the index with the vault folder's files and reads again those changed since (by size and change time),
   * those added, and drops those gone: changes another app made, which no write of this device reported.
   */
  refresh(): Promise<void> {
    return this.serial(async () => {
      await this.reconcile();
      await this.settle();
    });
  }

  /** Forgets the index and builds it again from the files (FR-NO-19). */
  rebuild(): Promise<void> {
    return this.serial(async () => {
      await this.forget();
      await this.settle();
    });
  }

  /** Forgets the index (signing out): it is built again from the files when next used. */
  clear(): Promise<void> {
    return this.serial(() => this.forget());
  }

  /** The vault's files, as links resolve to them. */
  targets(): Promise<LinkTargets> {
    return this.serial(async () => {
      await this.settle();
      return this.currentTargets();
    });
  }

  /** The links and embeds of the note at `path`, in order, each with the file it leads to; none when it is gone. */
  linksOf(path: string): Promise<OutgoingLink[]> {
    return this.serial(async () => {
      await this.settle();
      const text = await this.textOf(path);
      if (text === null) {
        return [];
      }
      const targets = this.currentTargets();
      return parseLinks(text).map((link) => ({
        syntax: link.syntax,
        embed: link.embed,
        path: link.path,
        subpath: link.subpath,
        display: link.display,
        target: targets.resolve(link.path, path),
        line: linkContext(text, link).line,
      }));
    });
  }

  /**
   * The notes linking to the file at `path` (FR-NO-12), by path, each with its links to it and their context: the
   * index finds the notes, and each is read as it is now.
   */
  backlinks(path: string): Promise<Backlink[]> {
    return this.serial(async () => {
      await this.settle();
      const rows = await this.store.db
        .selectDistinct({ fromPath: noteLink.fromPath })
        .from(noteLink)
        .where(eq(noteLink.toPath, path));
      const targets = this.currentTargets();
      const backlinks: Backlink[] = [];
      for (const source of rows.map((row) => row.fromPath).sort(byPath)) {
        const text = await this.textOf(source);
        const links = (text === null ? [] : parseLinks(text))
          .filter((link) => targets.resolve(link.path, source) === path)
          .map((link) => ({
            embed: link.embed,
            subpath: link.subpath,
            display: link.display,
            context: linkContext(text ?? '', link),
          }));
        if (links.length > 0) {
          backlinks.push({ source, links });
        }
      }
      return backlinks;
    });
  }

  /** The notes holding a link whose target is named one of `keys` (`fileNameKeys`): those a rename may change. */
  sourcesNamed(keys: readonly string[]): Promise<string[]> {
    return this.serial(async () => {
      await this.settle();
      const sources = new Set<string>();
      for (const chunk of chunks([...new Set(keys)], VALUES_PER_QUERY)) {
        const rows = await this.store.db
          .selectDistinct({ fromPath: noteLink.fromPath })
          .from(noteLink)
          .where(inArray(noteLink.targetName, chunk));
        for (const row of rows) {
          sources.add(row.fromPath);
        }
      }
      return [...sources].sort(byPath);
    });
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Loads the index on first use (comparing it with the files), then indexes every path reported since. */
  private async settle(): Promise<void> {
    try {
      if (!this.loaded) {
        await this.reconcile();
      }
      if (this.dirty.size > 0) {
        const paths = [...this.dirty];
        this.dirty.clear();
        const changes = new Map<string, VaultEntry | null>();
        for (const path of paths) {
          changes.set(path, isShownPath(path) ? await this.vault.stat(path) : null);
        }
        await this.apply(changes);
      }
    } catch (error) {
      // What was half done is found again by comparing with the files next time.
      this.loaded = false;
      throw error;
    }
  }

  /** Compares what was indexed with the vault folder's files, and indexes the difference. */
  private async reconcile(): Promise<void> {
    this.loaded = false;
    const rows = await this.store.db.select().from(noteLinkFile);
    this.files = new Set(rows.map((row) => row.path));
    this.targetsCache = null;
    // Every change reported until now is in what the folder lists.
    this.dirty.clear();
    const entries = (await this.vault.list()).filter((entry) => isShownPath(entry.path));
    const known = new Map(rows.map((row) => [row.path, row]));
    const changes = new Map<string, VaultEntry | null>();
    for (const entry of entries) {
      const row = known.get(entry.path);
      if (row?.size !== entry.size || row.modifiedAt !== entry.modifiedAt.getTime()) {
        changes.set(entry.path, entry);
      }
    }
    const listed = new Set(entries.map((entry) => entry.path));
    for (const row of rows) {
      if (!listed.has(row.path)) {
        changes.set(row.path, null);
      }
    }
    await this.apply(changes);
    this.loaded = true;
  }

  private async forget(): Promise<void> {
    this.loaded = false;
    this.files = new Set();
    this.targetsCache = null;
    this.dirty.clear();
    await this.store.db.batch([this.store.db.delete(noteLink), this.store.db.delete(noteLinkFile)]);
  }

  private currentTargets(): LinkTargets {
    this.targetsCache ??= new LinkTargets([...this.files].sort(byPath));
    return this.targetsCache;
  }

  /** The note's text; null when it is gone. */
  private async textOf(path: string): Promise<string | null> {
    try {
      return NoteDocument.decode(await this.vault.read(path)).text;
    } catch (error) {
      if (error instanceof VaultFileNotFoundError) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Indexes `changes` (each path's entry now, null when it is gone): the file set first, then each changed note's links,
   * then every other link a file that came or went may lead elsewhere; tells the listeners.
   */
  private async apply(changes: ReadonlyMap<string, VaultEntry | null>): Promise<void> {
    if (changes.size === 0) {
      return;
    }
    const { db } = this.store;
    const keys = new Set<string>();
    const present = new Map<string, VaultEntry>();
    const gone: string[] = [];
    for (const [path, entry] of changes) {
      if (entry === null) {
        if (this.files.delete(path)) {
          fileNameKeys(path).forEach((key) => keys.add(key));
        }
        gone.push(path);
      } else {
        if (!this.files.has(path)) {
          this.files.add(path);
          fileNameKeys(path).forEach((key) => keys.add(key));
        }
        present.set(path, entry);
      }
    }
    if (keys.size > 0) {
      this.targetsCache = null;
    }
    const targets = this.currentTargets();
    const read = new Set<string>();
    for (const [path, entry] of present) {
      const text = isNotePath(path) ? await this.textOf(path) : '';
      if (text === null) {
        // Gone since it was listed: a later report or comparison takes it out of the file set.
        gone.push(path);
        continue;
      }
      read.add(path);
      const rows = parseLinks(text).map((link) => ({
        fromPath: path,
        position: link.start,
        toTarget: link.path,
        subpath: link.subpath,
        embed: link.embed ? 1 : 0,
        targetName: linkNameKey(link.path, path),
        toPath: targets.resolve(link.path, path),
      }));
      const file = { path, size: entry.size, modifiedAt: entry.modifiedAt.getTime() };
      await db.batch([
        db.delete(noteLink).where(eq(noteLink.fromPath, path)),
        ...chunks(rows, ROWS_PER_INSERT).map((chunk) => db.insert(noteLink).values(chunk)),
        db.insert(noteLinkFile).values(file).onConflictDoUpdate({ target: noteLinkFile.path, set: file }),
      ]);
    }
    for (const chunk of chunks(gone, VALUES_PER_QUERY)) {
      await db.batch([
        db.delete(noteLink).where(inArray(noteLink.fromPath, chunk)),
        db.delete(noteLinkFile).where(inArray(noteLinkFile.path, chunk)),
      ]);
    }
    await this.resolveAgain([...keys], [...read]);
    for (const listener of [...this.listeners]) {
      listener([...changes.keys()]);
    }
  }

  /** Resolves again the links named one of `keys`, in notes other than those just read: where they lead may change. */
  private async resolveAgain(keys: readonly string[], read: readonly string[]): Promise<void> {
    const { db } = this.store;
    const targets = this.currentTargets();
    for (const chunk of chunks(keys, VALUES_PER_QUERY)) {
      const rows = await db
        .select()
        .from(noteLink)
        .where(
          and(
            inArray(noteLink.targetName, chunk),
            read.length > 0 && read.length <= VALUES_PER_QUERY ? notInArray(noteLink.fromPath, [...read]) : undefined,
          ),
        );
      const updates = rows.flatMap((row) => {
        const toPath = targets.resolve(row.toTarget, row.fromPath);
        return toPath === row.toPath
          ? []
          : [
              db
                .update(noteLink)
                .set({ toPath })
                .where(and(eq(noteLink.fromPath, row.fromPath), eq(noteLink.position, row.position))),
            ];
      });
      const [first, ...rest] = updates;
      if (first !== undefined) {
        await db.batch([first, ...rest]);
      }
    }
  }
}
