import { systemClock, type Clock } from '../platform/clock';
import type { ItemChangeInput, PermanentDeletion, SigningDevice } from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import { randomUuid } from '../vault/content-keys';
import {
  fieldChanges,
  HISTORY_ENTRY_KIND,
  type FieldChange,
  readHistoryEntry,
  signHistoryEntry,
  writeHistoryEntry,
  type HistoryEntry,
} from './history-records';

/**
 * A change saved to an item's record (FR-HI-01): the item, the content key it is saved under, which its entry takes
 * (its project's, or the personal key), and its record's body before the change (null for a new item) and after it.
 */
export interface RecordedChange {
  itemId: string;
  contentKeyId: string;
  before: Uint8Array | null;
  after: Uint8Array;
  /** A comment's change only (UC-64): the issue the comment is on, which its entry names (history-records.ts). */
  workItem?: string;
  /** Changes that are no field of the record (history-records.ts): a move to the Trash or out of it, `trashedAt`. */
  extra?: Record<string, FieldChange>;
  /** An undo's change only (UC-69, FR-HI-04): the entry it undoes, which its entry names. */
  undoes?: string;
}

/** What records the changes of the work items, comments, projects and views (FR-HI-01): ItemHistory. */
export interface HistoryRecorder {
  /** Records `change` as an entry of its item's history, when a field's value changed. */
  record(change: RecordedChange): Promise<void>;
  /**
   * Deletes the entries of the item `itemId` for good, on this device and, for one uploaded already, on the remote: what
   * a draft discarded before it was numbered leaves (UC-61 AF-05).
   */
  forget(itemId: string): Promise<void>;
}

/** No history recorded: what the work items and the projects keep without one. */
export const NO_HISTORY: HistoryRecorder = {
  record: () => Promise.resolve(),
  forget: () => Promise.resolve(),
};

export interface ItemHistoryOptions {
  items: () => Promise<{ ofKind(kind: string): Promise<LocalItem[]> }>;
  /** What saves the entries, each a new item, and drops one never uploaded: the SyncEngine. */
  sync: {
    save(change: ItemChangeInput): Promise<LocalItem>;
    setTrashed(itemId: string, trashedAt: Date | null): Promise<LocalItem | null>;
    deletePermanently(itemId: string): Promise<PermanentDeletion | null>;
  };
  /** This device's identifier and signing key, which every entry is signed with; null when signed out. */
  device: () => Promise<SigningDevice | null>;
  clock?: Clock;
  newId?: () => string;
}

/**
 * The items' history (FR-HI-01, BR-47, §4.12): each change a device makes to a work item, a comment, a project or a view
 * is a history entry of its own (history-records.ts), signed by the device, encrypted with the content key the item is
 * saved under, and synced like any record, never changed once written. An entry names each field whose value changed,
 * with the value before and after; a change that changes no value records none; a comment's names its issue too.
 * Reviewing, listing a device's changes and undoing are UC-69's; this records them, and reads an item's entries back,
 * oldest first.
 */
export class ItemHistory implements HistoryRecorder {
  private readonly clock: Clock;
  private readonly newId: () => string;

  constructor(private readonly options: ItemHistoryOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
  }

  async record({ itemId, contentKeyId, before, after, workItem, extra, undoes }: RecordedChange): Promise<void> {
    const changes = { ...fieldChanges(before, after), ...extra };
    if (Object.keys(changes).length === 0) {
      return;
    }
    // Signed out, a device changes nothing it could sync: there is no device to name.
    const device = await this.options.device();
    if (device === null) {
      return;
    }
    const unsigned = {
      id: this.newId(),
      item: itemId,
      device: device.id,
      at: this.clock.now().getTime(),
      changes,
      ...(workItem === undefined ? {} : { workItem }),
      ...(undoes === undefined ? {} : { undoes }),
    };
    const signature = await signHistoryEntry(device.signingPrivateKey, unsigned);
    await this.options.sync.save({
      itemId: unsigned.id,
      kind: HISTORY_ENTRY_KIND,
      name: HISTORY_ENTRY_KIND,
      contentKeyId,
      body: writeHistoryEntry({ ...unsigned, signature }),
    });
  }

  /** Every entry this device holds out of the Trash, of every item, oldest first; ties by entry id (UC-69). */
  async all(): Promise<HistoryEntry[]> {
    return (await this.held())
      .map(({ entry }) => entry)
      .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** The entries of the item `itemId` this device holds out of the Trash, oldest first; ties by entry id. */
  async entriesOf(itemId: string): Promise<HistoryEntry[]> {
    return (await this.held())
      .filter(({ entry }) => entry.item === itemId)
      .map(({ entry }) => entry)
      .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  async forget(itemId: string): Promise<void> {
    for (const { item, entry } of await this.held()) {
      if (entry.item === itemId) {
        await this.options.sync.setTrashed(item.itemId, this.clock.now());
        await this.options.sync.deletePermanently(item.itemId);
      }
    }
  }

  private async held(): Promise<{ item: LocalItem; entry: HistoryEntry }[]> {
    const held: { item: LocalItem; entry: HistoryEntry }[] = [];
    for (const item of await (await this.options.items()).ofKind(HISTORY_ENTRY_KIND)) {
      const entry = item.trashedAt === null && item.deleting !== true ? readHistoryEntry(item.itemId, item.body) : null;
      if (entry !== null) {
        held.push({ item, entry });
      }
    }
    return held;
  }
}
