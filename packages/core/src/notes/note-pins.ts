import { systemClock, type Clock } from '../platform/clock';
import type { VaultStore } from '../storage/vault-store';
import type { SyncEngine } from '../sync/sync-engine';
import type { RecordStoreSyncItems } from '../sync/sync-items';
import { isNotePath, noteTitle } from './entry-names';
import { EntryNotFoundError } from './organize';
import { NotANoteError, PIN_ITEM_NAME, PIN_KIND, pinRecordBody, pinStates, type PinState } from './pins';

/** A pinned note (UC-24): its item, where it is in the vault, and its title as the file tree shows it. */
export interface PinnedNote {
  itemId: string;
  path: string;
  title: string;
}

/** What pinning or unpinning a note did: whether it is pinned now, and whether that changed anything. */
export interface PinChange {
  itemId: string;
  path: string;
  pinned: boolean;
  changed: boolean;
}

export interface NotePinsOptions {
  vault: () => Promise<VaultStore>;
  items: () => Promise<Pick<RecordStoreSyncItems, 'itemAt' | 'files' | 'ofKind' | 'summary'>>;
  sync: Pick<SyncEngine, 'save'>;
  clock?: Clock;
}

function byTitle(a: PinnedNote, b: PinnedNote): number {
  const left = a.title.toLowerCase();
  const right = b.title.toLowerCase();
  if (left !== right) {
    return left < right ? -1 : 1;
  }
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/**
 * The vault's pinned notes (UC-24, FR-NO-18). A pin is a record, synced as an item of its own (`pins.ts`), naming the
 * note by its item, so it follows the note through renames and moves (UC-20) and through edits on any device. Pinning
 * an already pinned note unpins it (AF-01). A note deleted, to the Trash here or on another device, or from the vault
 * folder by another app, leaves the pinned notes at once, and its pin is released, unpinned and put in the Trash with
 * the note, when the pins are reconciled (AF-02).
 */
export class NotePins {
  private readonly clock: Clock;

  constructor(private readonly options: NotePinsOptions) {
    this.clock = options.clock ?? systemClock;
  }

  /** The pin records out of the Trash and each note's state, by the note's item. */
  private async states() {
    const items = await this.options.items();
    const records = (await items.ofKind(PIN_KIND)).filter((item) => item.trashedAt === null);
    return { items, records, states: pinStates(records) };
  }

  /**
   * The pinned notes in the vault folder, by title without case, then by path: what the Today dashboard lists (UC-38
   * step 4). A note in the Trash, gone from the vault folder, or not on this device yet is left out.
   */
  async pinned(): Promise<PinnedNote[]> {
    const { items, states } = await this.states();
    const pinned = new Set([...states].filter(([, state]) => state.pinned).map(([note]) => note));
    if (pinned.size === 0) {
      return [];
    }
    const vault = await this.options.vault();
    const notes: PinnedNote[] = [];
    for (const { itemId, path } of await items.files()) {
      if (pinned.has(itemId) && isNotePath(path) && (await vault.stat(path)) !== null) {
        notes.push({ itemId, path, title: noteTitle(path) });
      }
    }
    return notes.sort(byTitle);
  }

  /** Whether the note at `path` is pinned. */
  async isPinned(path: string): Promise<boolean> {
    const { items, states } = await this.states();
    const itemId = await items.itemAt(path);
    return itemId !== null && states.get(itemId)?.pinned === true;
  }

  /** Pins the note at `path`, or unpins it when it is pinned (AF-01). */
  async toggle(path: string): Promise<PinChange> {
    return this.change(path, (state) => state?.pinned !== true);
  }

  /** Pins or unpins the note at `path`; nothing changes when it already is as asked. */
  async set(path: string, pinned: boolean): Promise<PinChange> {
    return this.change(path, () => pinned);
  }

  private async change(path: string, wanted: (state: PinState | undefined) => boolean): Promise<PinChange> {
    if (!isNotePath(path)) {
      throw new NotANoteError();
    }
    const vault = await this.options.vault();
    if ((await vault.stat(path)) === null) {
      throw new EntryNotFoundError();
    }
    const { items, records, states } = await this.states();
    // A note another app wrote becomes an item where it is, so its pin has an item to name.
    const itemId =
      (await items.itemAt(path)) ??
      (await this.options.sync.save({ kind: 'note', name: path, body: await vault.read(path) })).itemId;
    const state = states.get(itemId);
    const pinned = wanted(state);
    if ((state?.pinned ?? false) === pinned) {
      return { itemId, path, pinned, changed: false };
    }
    const at = this.changeTime(state);
    const own = records.filter((record) => state?.records.includes(record.itemId) === true);
    if (own.length === 0) {
      await this.options.sync.save({ kind: PIN_KIND, name: PIN_ITEM_NAME, body: pinRecordBody(itemId, pinned, at) });
    }
    // Every record of the note takes the change: two made at once by two devices then say the same.
    for (const record of own) {
      await this.options.sync.save({
        itemId: record.itemId,
        kind: PIN_KIND,
        name: record.name,
        body: pinRecordBody(itemId, pinned, at, record.body),
      });
    }
    return { itemId, path, pinned, changed: true };
  }

  /**
   * When a change made now is: now, or just after the change it replaces when this device's clock is behind the one
   * that made it, so the change made last here is the later one everywhere (FR-SY-06).
   */
  private changeTime(state: PinState | undefined): number {
    const now = this.clock.now().getTime();
    return state === undefined ? now : Math.max(now, state.at + 1);
  }

  /**
   * Releases the pins of deleted notes (AF-02): a note in the Trash, here or by another device's change, or whose file
   * another app removed from the vault folder. Each of its records is unpinned and put in the Trash, so the remote
   * purges it with the note; restoring the note does not pin it again. A note this device does not hold yet keeps its
   * pin: it may still be on its way. Answers how many pinned notes were released.
   */
  async reconcile(): Promise<number> {
    const { items, records, states } = await this.states();
    if (states.size === 0) {
      return 0;
    }
    const vault = await this.options.vault();
    const indexed = new Map((await items.files()).map(({ itemId, path }) => [itemId, path]));
    let released = 0;
    for (const [note, state] of states) {
      const summary = await items.summary(note);
      if (summary === null) {
        continue;
      }
      // A file is gone when it is not where both its item and the index say: a note being renamed, its item named anew
      // before the index follows, is not.
      const indexedPath = indexed.get(note);
      const gone =
        summary.trashedAt !== null || (indexedPath === summary.name && (await vault.stat(indexedPath)) === null);
      if (!gone) {
        continue;
      }
      const at = this.changeTime(state);
      const trashedAt = this.clock.now();
      for (const record of records.filter((each) => state.records.includes(each.itemId))) {
        await this.options.sync.save({
          itemId: record.itemId,
          kind: PIN_KIND,
          name: record.name,
          body: pinRecordBody(note, false, at, record.body),
          trashedAt,
        });
      }
      released += state.pinned ? 1 : 0;
    }
    return released;
  }
}
