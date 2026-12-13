import { and, count, countDistinct, eq, gte, inArray, lt, notInArray, or, sql, type SQL } from 'drizzle-orm';

import type { RecordStore } from '../storage/record-store';
import { noteLink, noteLinkFile, noteTag, noteText } from '../storage/schema';
import type { VaultEntry, VaultStore } from '../storage/vault-store';
import { isNotePath, noteTitle } from './entry-names';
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
import {
  HIGHLIGHT_END,
  HIGHLIGHT_START,
  markedText,
  matchLine,
  searchQuery,
  SNIPPET_CUT,
  type MarkedText,
} from './search';
import { isTagUnder, noteTags, parseTags, tagKey } from './tags';

// The note index (the System Requirements Document's §4.15 NoteLink, NoteTag and search index): every link and embed of
// the vault's notes, with the file each leads to, so a note's backlinks (FR-NO-12) and the notes a rename must look at
// (UC-20) are found without reading the whole vault (UC-21); every note's tags (FR-NO-13); and every note's text, in an
// SQLite FTS5 table, for full-text search (FR-NO-14, UC-22). It follows the files, never the other way round: the vault
// the app writes through reports each path it changes (`watchedVault`), the files' size and change time say what
// another app changed since the index last read them, and an empty index is a missing one, rebuilt from the files
// (FR-NO-19). Each note changed is read once, and its links, tags and text are kept together.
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

/** A note a search found (UC-22 step 2). */
export interface NoteSearchResult {
  path: string;
  /** The note's name, without `.md`, and where the search matched in it. */
  title: MarkedText;
  /** The part of the note around its best match, or around its tag for a tag alone; its start when only the name matched. */
  context: MarkedText;
  /** The line of the context's first match, from 1; null when the search matched only the note's name or folder. */
  line: number | null;
}

export interface NoteSearchResults {
  /** The best matches, best first (by path for a tag alone), up to the limit. */
  results: NoteSearchResult[];
  /** How many notes match in all. */
  total: number;
}

export interface NoteSearchOptions {
  /** Only the notes with this tag, or one nested under it (`#area` takes in `#area/topic`), in any case. */
  tag?: string;
  /** How many results to answer at most; 50 when not given. */
  limit?: number;
}

/** A tag of the vault's notes, as its key, and how many notes have it. */
export interface TagCount {
  tag: string;
  notes: number;
}

/** How many results a search answers when not told. */
export const SEARCH_LIMIT = 50;
/** How many words of a note a search result's context shows at most. */
const CONTEXT_WORDS = 24;
/** How the name, the folder and the text weigh in a search's ranking (FTS5's bm25): a match in the name first. */
const RANK = sql.raw('bm25(note_search, 10.0, 4.0, 1.0)');

export interface NoteIndexOptions {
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

function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

/** The notes with the tag `key` or one nested under it: `key/…` sorts from `key/` to just before `key0`. */
function taggedNotes(key: string): SQL {
  return sql`${noteText.path} IN (SELECT ${noteTag.path} FROM ${noteTag} WHERE ${or(
    eq(noteTag.tag, key),
    and(gte(noteTag.tag, `${key}/`), lt(noteTag.tag, `${key}0`)),
  )})`;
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
    // What a scan of the vault folder reads (UC-17), where the store has it.
    ...(vault.chunks === undefined ? {} : { chunks: vault.chunks.bind(vault) }),
    ...(vault.folderState === undefined ? {} : { folderState: vault.folderState.bind(vault) }),
    ...(vault.folders === undefined ? {} : { folders: vault.folders.bind(vault) }),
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
export class NoteIndex {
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

  constructor(private readonly options: NoteIndexOptions) {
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

  /**
   * The text of the note at `path` as the index last read it, without taking in any change first; null when it holds
   * none. What a note another app removed last held, as far as Mosaic knows (UC-17: it goes to the Trash with it).
   */
  async indexedText(path: string): Promise<string | null> {
    const rows = await this.store.db
      .select({ body: noteText.body })
      .from(noteText)
      .where(eq(noteText.path, path))
      .limit(1);
    return rows[0]?.body ?? null;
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

  /**
   * The notes matching what the User typed (UC-22, FR-NO-14), best first, each with its name and the part of its text
   * around a match highlighted: every word as the start of a word, in any case and with or without accents, a quoted
   * phrase as it is; with `tag`, only notes with that tag (FR-NO-13), and with a tag alone, every note that has it.
   * Nothing typed that can match, and no tag, finds nothing.
   */
  search(query: string, options: NoteSearchOptions = {}): Promise<NoteSearchResults> {
    return this.serial(async () => {
      await this.settle();
      const match = searchQuery(query);
      const key = tagKey(options.tag ?? '');
      const tag = key === '' ? null : key;
      const limit = options.limit ?? SEARCH_LIMIT;
      if (match !== null) {
        return this.matching(match, tag, limit);
      }
      return tag === null ? { results: [], total: 0 } : this.tagged(tag, limit);
    });
  }

  /** The tags of the vault's notes, by key, each with how many notes have it (FR-NO-13). */
  tags(): Promise<TagCount[]> {
    return this.serial(async () => {
      await this.settle();
      const rows = await this.store.db
        .select({ tag: noteTag.tag, notes: count() })
        .from(noteTag)
        .groupBy(noteTag.tag)
        .orderBy(noteTag.tag);
      return rows.map((row) => ({ tag: row.tag, notes: row.notes }));
    });
  }

  /** The notes the FTS5 query `match` finds, with `tag` when given. */
  private async matching(match: string, tag: string | null, limit: number): Promise<NoteSearchResults> {
    const { db } = this.store;
    const where = sql`note_search MATCH ${match}${tag === null ? sql`` : sql` AND ${taggedNotes(tag)}`}`;
    const from = sql`note_search JOIN ${noteText} ON ${noteText.id} = note_search.rowid`;
    const rows = await db.values<[string, string, string, string]>(
      sql`SELECT ${noteText.path}, highlight(note_search, 0, ${HIGHLIGHT_START}, ${HIGHLIGHT_END}),
        snippet(note_search, 2, ${HIGHLIGHT_START}, ${HIGHLIGHT_END}, ${SNIPPET_CUT}, ${CONTEXT_WORDS}), ${noteText.body}
        FROM ${from} WHERE ${where} ORDER BY ${RANK}, ${noteText.path} LIMIT ${limit}`,
    );
    const [total] = await db.values<[unknown]>(sql`SELECT count(*) FROM ${from} WHERE ${where}`);
    return {
      results: rows.map(([path, title, snippet, body]) => ({
        path,
        title: markedText(title),
        context: markedText(snippet),
        line: matchLine(body, snippet),
      })),
      total: Number(total?.[0] ?? 0),
    };
  }

  /** The notes with the tag `key`, or one nested under it, by path, each with the line of its first such tag. */
  private async tagged(key: string, limit: number): Promise<NoteSearchResults> {
    const { db } = this.store;
    const rows = await db
      .select({ path: noteText.path, title: noteText.title, body: noteText.body })
      .from(noteText)
      .where(taggedNotes(key))
      .orderBy(noteText.path)
      .limit(limit);
    const [total] = await db
      .select({ notes: countDistinct(noteText.path) })
      .from(noteText)
      .where(taggedNotes(key));
    return {
      results: rows.map(({ path, title, body }) => {
        const mention = parseTags(body).find((each) => isTagUnder(tagKey(each.tag), key));
        const context = mention === undefined ? { line: 1, text: '', start: 0, end: 0 } : linkContext(body, mention);
        return {
          path,
          title: { text: title, matches: [] },
          context: {
            text: context.text,
            matches: mention === undefined ? [] : [{ start: context.start, end: context.end }],
          },
          line: mention === undefined ? null : context.line,
        };
      }),
      total: total?.notes ?? 0,
    };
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
    const { db } = this.store;
    await db.batch([db.delete(noteLink), db.delete(noteTag), db.delete(noteText), db.delete(noteLinkFile)]);
  }

  private currentTargets(): LinkTargets {
    this.targetsCache ??= new LinkTargets([...this.files].sort(byPath));
    return this.targetsCache;
  }

  /** The note's text; null when it is gone or cannot be read. */
  private async textOf(path: string): Promise<string | null> {
    try {
      return NoteDocument.decode(await this.vault.read(path)).text;
    } catch {
      // Gone, or a file that cannot be read (UC-17 AF-02): left out of the index until a later comparison reads it.
      return null;
    }
  }

  /**
   * Indexes `changes` (each path's entry now, null when it is gone): the file set first, then each changed note's links,
   * tags and text, then every other link a file that came or went may lead elsewhere; tells the listeners.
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
      const tags = isNotePath(path) ? noteTags(text).map((tag) => ({ path, tag })) : [];
      const note = { path, title: noteTitle(path), folder: folderOf(path), body: text };
      const file = { path, size: entry.size, modifiedAt: entry.modifiedAt.getTime() };
      await db.batch([
        db.delete(noteLink).where(eq(noteLink.fromPath, path)),
        ...chunks(rows, ROWS_PER_INSERT).map((chunk) => db.insert(noteLink).values(chunk)),
        db.delete(noteTag).where(eq(noteTag.path, path)),
        ...chunks(tags, ROWS_PER_INSERT).map((chunk) => db.insert(noteTag).values(chunk)),
        isNotePath(path)
          ? db.insert(noteText).values(note).onConflictDoUpdate({ target: noteText.path, set: note })
          : db.delete(noteText).where(eq(noteText.path, path)),
        db.insert(noteLinkFile).values(file).onConflictDoUpdate({ target: noteLinkFile.path, set: file }),
      ]);
    }
    for (const chunk of chunks(gone, VALUES_PER_QUERY)) {
      await db.batch([
        db.delete(noteLink).where(inArray(noteLink.fromPath, chunk)),
        db.delete(noteTag).where(inArray(noteTag.path, chunk)),
        db.delete(noteText).where(inArray(noteText.path, chunk)),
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
