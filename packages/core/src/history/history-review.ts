import { matchingIds } from '../id-prefix';
import type { DeviceKind } from '../devices/devices';
import { isNotePath } from '../notes/entry-names';
import { systemClock, type Clock } from '../platform/clock';
import { COMMENT_KIND, readCommentRecord } from '../projects/comment-records';
import { readMilestoneRecord } from '../projects/milestone-records';
import {
  BOARD_COLUMN_KIND,
  MILESTONE_KIND,
  PROJECT_KIND,
  readBoardColumnRecord,
  readProjectRecord,
  readViewRecord,
  VIEW_KIND,
  WORK_ITEM_KIND,
} from '../projects/project-records';
import { readWorkItemRecord } from '../projects/work-item-records';
import { readFieldRecord } from '../sync/field-merge';
import type { LocalItem } from '../sync/sync-items';
import { AGENT_CANNOT_UNDO } from '../vault/project-content-keys';
import {
  HistoryChangedSinceError,
  HistoryEntryAmbiguousError,
  HistoryEntryNotFoundError,
  HistoryItemGoneError,
  HistoryItemInTrashError,
  HistoryNothingToUndoError,
  type ChangedField,
} from './history-errors';
import {
  canonicalJson,
  historyCutoff,
  TRASHED_AT_CHANGE,
  type FieldChange,
  type HistoryEntry,
} from './history-records';
import {
  changesInWords,
  fieldLabel,
  shortText,
  valueInWords,
  type ChangeInWords,
  type HistoryItemKind,
  type HistoryNames,
} from './history-words';

// Reviewing and undoing the vault's history (UC-69, FR-HI-02 to FR-HI-05, BR-47): an item's entries, newest first, an
// issue's with its comments'; a device's entries across the vault, so the User can review what an agent did; and undoing
// an entry on a full device, by the opposite change made through the item's own write path (WorkItems, Milestones,
// Projects, ProjectViews, Comments, the Trash), recorded as a new entry naming the one it undoes. Only the entries this
// device holds are listed: an agent device holds its projects' only (§7, "Review history ⚠️ its projects"). An entry older
// than 1 year is listed nowhere (AF-03); the full devices remove it as they sync (SyncEngine).

/** How many entries a list shows at first, and how many more each *Show more* adds. */
export const HISTORY_PAGE = 50;

/** The device that made a change, as the history names it (FR-HI-02). */
export interface HistoryDevice {
  id: string;
  /** Its name on the device list; "another device" when the list does not name it, or cannot be read (offline). */
  name: string;
  /** Whether it is an agent device, which the history marks. */
  agent: boolean;
  /** Whether it was removed from the vault since: the history names it so. */
  removed: boolean;
  /** Whether it is this device. */
  current: boolean;
}

/** The item an entry is about, as the history names it. */
export interface HistoryItem {
  id: string;
  kind: HistoryItemKind;
  /** Its title or name now; when it is gone, the last one its entries gave it. */
  name: string;
  /** Whether this device holds it: false once it was deleted permanently. */
  exists: boolean;
  inTrash: boolean;
  /** The project it belongs to (a project's own id for a project); null when unknown. */
  projectId: string | null;
  /** That project's key; null when unknown. */
  projectKey: string | null;
  /** An issue's number, or a comment's issue's; null for a draft and the others. */
  number: number | null;
  /** A comment's issue; null for the others. */
  issueId: string | null;
}

/** What an entry did, in one word: made the item, changed it, put it in the Trash (or deleted it) or brought it back. */
export type HistoryAction = 'created' | 'changed' | 'deleted' | 'restored';

/**
 * What undoing an entry does to its item: deletes it (undoing its creation, or its restoring), restores it (undoing its
 * deletion), or changes its fields back; the app and the CLI confirm a deletion first, as the item's own does.
 */
export type HistoryUndoing = 'deletes' | 'restores' | 'changes';

/** An entry of the history as it is listed (FR-HI-02, FR-HI-03). */
export interface HistoryLine {
  id: string;
  item: HistoryItem;
  device: HistoryDevice;
  at: Date;
  action: HistoryAction;
  /** What undoing it does to its item. */
  undoing: HistoryUndoing;
  /** Each field it changed, said in words, in the order of their names. */
  changes: ChangeInWords[];
  /** Each field it changed, as the entry holds it. */
  raw: Record<string, FieldChange>;
  /** An issue's history only: the comment an entry of one of its comments is about, its text shortened. */
  comment: { id: string; excerpt: string } | null;
  /** The entry this one undoes; null for any other change. */
  undoes: string | null;
  /** The latest undo of this entry kept: its id, when and by which device; null while it is not undone. */
  undoneBy: { id: string; at: Date; device: HistoryDevice } | null;
}

/** A page of a list of entries, newest first: `more` when older ones are kept beyond it. */
export interface HistoryPage {
  entries: HistoryLine[];
  more: boolean;
}

/** How an undo is made (UC-69): AF-01's answer, and what a deletion or a restoring it makes needs. */
export interface UndoOptions {
  /** Restore anyway the fields changed since the entry (AF-01); without it, HistoryChangedSinceError names them. */
  anyway?: boolean;
  /** The issue project an issue or a milestone whose own is gone for good goes into, when its deletion is undone. */
  project?: string;
  /** A project's work items, when undoing its creation deletes it (UC-31 step 2): moved, or to the Trash with it. */
  workItems?: 'move' | 'trash';
  /** Where an issue project's issues and milestones move, with `workItems: 'move'`. */
  moveTo?: string;
}

/** What an undo did: the entry undone, as it is listed now. */
export interface Undone {
  entry: HistoryLine;
}

/** What makes an undo's change, each kind of item through its own write path, taking the entry undone to name it. */
export interface UndoTargets {
  workItems: {
    undoChanges(id: string, values: Readonly<Record<string, unknown>>, undoes: string): Promise<unknown>;
    deleteTask(id: string, mark: { undoes?: string }): Promise<unknown>;
  };
  milestones: {
    undoChanges(id: string, values: Readonly<Record<string, unknown>>, undoes: string): Promise<unknown>;
    delete(id: string, mark: { undoes?: string }): Promise<unknown>;
  };
  projects: {
    undoChanges(id: string, values: Readonly<Record<string, unknown>>, undoes: string): Promise<unknown>;
    delete(
      id: string,
      choice: { workItems?: 'move' | 'trash'; moveTo?: string },
      mark: { undoes?: string },
    ): Promise<unknown>;
  };
  views: {
    undoChanges(id: string, values: Readonly<Record<string, unknown>>, undoes: string): Promise<unknown>;
    delete(id: string, mark: { undoes?: string }): Promise<unknown>;
  };
  comments: {
    edit(id: string, body: string, mark: { undoes?: string }): Promise<unknown>;
    delete(id: string, mark: { undoes?: string }): Promise<unknown>;
    restoreDeleted(id: string, body: string, undoes: string): Promise<unknown>;
  };
  /** The vault's Trash, which restores an item deleted to it as UC-51 does (AF-04, AF-05 included). */
  trash: { restore(given: string, options: { project?: string; undoes?: string }): Promise<unknown> };
}

export interface HistoryReviewOptions {
  /** The entries this device holds out of the Trash: ItemHistory. */
  history: () => { all(): Promise<HistoryEntry[]> };
  items: () => Promise<{
    ofKind(kind: string): Promise<LocalItem[]>;
    get(itemId: string): Promise<LocalItem | null>;
    files(): Promise<{ path: string; itemId: string }[]>;
  }>;
  /** A device's name and kind, from the device list (SyncEngine.deviceOf). */
  devices: (deviceId: string) => Promise<{ name: string; kind: DeviceKind | null; removed?: boolean }>;
  /** This device's identifier; null when signed out. */
  device: () => Promise<{ id: string } | null>;
  /** Refuses an agent device the undoing (AF-04, §7): ProjectContentKeys. */
  keys: { requireFullDevice(refusal: string): Promise<void> };
  /** What makes the undos' changes. */
  targets: () => UndoTargets;
  clock?: Clock;
}

/** The field set when an item of each kind is made, and never changed after: its first entry, its creation, has it. */
const MADE_WITH: Readonly<Record<string, string>> = {
  [WORK_ITEM_KIND]: 'kind',
  [MILESTONE_KIND]: 'createdAt',
  [PROJECT_KIND]: 'kind',
  [VIEW_KIND]: 'project',
  [COMMENT_KIND]: 'workItem',
};

/** The fields an undo never gives back, nor compares (AF-01): the item's own and the sync's, never a person's. */
const NOT_RESTORED: ReadonlySet<string> = new Set([
  'kind',
  'createdAt',
  'number',
  'numberedIn',
  'editedAt',
  'contentKeyId',
  'inbox',
  'device',
  'workItem',
  TRASHED_AT_CHANGE,
]);

const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** What undoing an entry is: making the item again is deleting it, and so on (UC-69 step 3, decision 3). */
type UndoKind = 'creation' | 'deletion' | 'restoring' | 'comment-deletion' | 'fields';

function undoKindOf(entry: HistoryEntry, kind: string): UndoKind {
  const made = MADE_WITH[kind];
  const madeWith = made === undefined ? undefined : entry.changes[made];
  if (madeWith?.old === null && madeWith.new !== null) {
    return 'creation';
  }
  const trashed = entry.changes[TRASHED_AT_CHANGE];
  if (trashed !== undefined && !isTime(trashed.old) && isTime(trashed.new)) {
    return 'deletion';
  }
  if (trashed !== undefined && isTime(trashed.old) && !isTime(trashed.new)) {
    return 'restoring';
  }
  const deleted = entry.changes.deletedAt;
  if (kind === COMMENT_KIND && deleted !== undefined && !isTime(deleted.old) && isTime(deleted.new)) {
    return 'comment-deletion';
  }
  return 'fields';
}

function actionOf(entry: HistoryEntry, kind: string): HistoryAction {
  const undo = undoKindOf(entry, kind);
  if (undo === 'creation') {
    return 'created';
  }
  if (undo === 'deletion' || undo === 'comment-deletion') {
    return 'deleted';
  }
  if (undo === 'restoring') {
    return 'restored';
  }
  const removed = entry.changes.removedAt;
  if (removed !== undefined) {
    return isTime(removed.new) ? 'deleted' : 'restored';
  }
  return 'changed';
}

function undoingOf(entry: HistoryEntry, kind: string): HistoryUndoing {
  const undo = undoKindOf(entry, kind);
  if (undo === 'creation' || undo === 'restoring') {
    return 'deletes';
  }
  if (undo === 'deletion' || undo === 'comment-deletion') {
    return 'restores';
  }
  const removed = entry.changes.removedAt;
  if (removed !== undefined) {
    return isTime(removed.new) ? 'restores' : 'deletes';
  }
  return 'changes';
}

function newestFirst(a: HistoryEntry, b: HistoryEntry): number {
  return b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/** Each field's value in a record's body, by name: what an undo compares with the entry's new values (AF-01). */
function valuesOf(body: Uint8Array): Record<string, unknown> {
  const record = readFieldRecord(body);
  return Object.fromEntries(Object.entries(record?.fields ?? {}).map(([name, field]) => [name, field.v ?? null]));
}

/** The vault's history as it is reviewed and undone (UC-69). */
export class HistoryReview {
  private readonly clock: Clock;

  constructor(private readonly options: HistoryReviewOptions) {
    this.clock = options.clock ?? systemClock;
  }

  /**
   * The history of the item `itemId` (step 1, FR-HI-02): its entries kept, newest first, an issue's with its comments'
   * entries (UC-64's `workItem`), each saying which comment; the first `limit`, and whether there are more.
   */
  async itemHistory(itemId: string, { limit = HISTORY_PAGE }: { limit?: number } = {}): Promise<HistoryPage> {
    const wanted = itemId.toLowerCase();
    return this.page(
      (entry) => entry.item.toLowerCase() === wanted || entry.workItem?.toLowerCase() === wanted,
      limit,
      itemId,
    );
  }

  /**
   * The changes the device `deviceId` made across the vault (step 1, FR-HI-03), as far as this device holds them: its
   * entries kept, newest first, each naming its item; the first `limit`, and whether there are more.
   */
  async deviceChanges(deviceId: string, { limit = HISTORY_PAGE }: { limit?: number } = {}): Promise<HistoryPage> {
    const wanted = deviceId.toLowerCase();
    return this.page((entry) => entry.device.toLowerCase() === wanted, limit, null);
  }

  /** The item `itemId` as the history names it, whether or not any entry of it is kept. */
  async item(itemId: string): Promise<HistoryItem> {
    const kept = await this.kept();
    const { item } = await this.itemOf(await this.options.items(), itemId, kept, await this.names(null));
    return item;
  }

  /** The devices whose changes the entries kept name, by id, each once: what `mosaic history device` matches. */
  async devicesSeen(): Promise<string[]> {
    const seen = new Map<string, string>();
    for (const entry of await this.kept()) {
      seen.set(entry.device.toLowerCase(), entry.device);
    }
    return [...seen.values()];
  }

  /**
   * The entry `given` names (the CLI's `<entry-id>`): its id, or the start of it, in any case, among the entries kept.
   * HistoryEntryNotFoundError when none has it; HistoryEntryAmbiguousError when more than one id starts with it.
   */
  async find(given: string): Promise<HistoryLine> {
    const kept = await this.kept();
    const entry = this.named(kept, given);
    const [line] = await this.lines([entry], kept, null);
    if (line === undefined) {
      throw new HistoryEntryNotFoundError();
    }
    return line;
  }

  /**
   * Undoes the entry `given` names (steps 2 and 3, FR-HI-04) on a full device: the opposite change of every field it
   * changed, made through its item's own write path and recorded as a new entry naming it. Its creation undone is its
   * deletion to the Trash (a comment's, its deletion); its deletion to the Trash undone is its restoring, as the Trash
   * restores it (UC-51 AF-04, AF-05: `options.project`); a deleted comment is written back (AF-02). A field changed since
   * the entry is listed by HistoryChangedSinceError unless `options.anyway` (AF-01); a value the item no longer allows is
   * refused with its own error, nothing saved. AgentDeviceRefusedError on an agent device (AF-04);
   * HistoryItemGoneError when the item is no longer here; HistoryItemInTrashError for a field's change of an item in the
   * Trash; HistoryNothingToUndoError when it is as it was already.
   */
  async undo(given: string, options: UndoOptions = {}): Promise<Undone> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_UNDO);
    const kept = await this.kept();
    const entry = this.named(kept, given);
    const items = await this.options.items();
    const item = await items.get(entry.item);
    if (item === null || item.deleting === true) {
      throw new HistoryItemGoneError();
    }
    const targets = this.options.targets();
    const mark = { undoes: entry.id };
    const inTrash = item.trashedAt !== null;
    switch (undoKindOf(entry, item.kind)) {
      case 'creation':
        if (inTrash || (item.kind === COMMENT_KIND && readCommentRecord(item.body)?.deletedAt != null)) {
          throw new HistoryNothingToUndoError();
        }
        await this.deleteItem(targets, item, options, mark);
        break;
      case 'deletion':
        if (!inTrash) {
          throw new HistoryNothingToUndoError();
        }
        await targets.trash.restore(item.itemId, {
          ...(options.project === undefined ? {} : { project: options.project }),
          undoes: entry.id,
        });
        break;
      case 'restoring':
        if (inTrash) {
          throw new HistoryNothingToUndoError();
        }
        await this.deleteItem(targets, item, options, mark);
        break;
      case 'comment-deletion': {
        const body = entry.changes.body?.old;
        await targets.comments.restoreDeleted(item.itemId, typeof body === 'string' ? body : '', entry.id);
        break;
      }
      case 'fields':
        if (inTrash) {
          throw new HistoryItemInTrashError();
        }
        await this.undoFields(targets, item, entry, options);
        break;
    }
    const after = await this.kept();
    const now = after.find((each) => each.id === entry.id) ?? entry;
    const [line] = await this.lines([now], after, null);
    if (line === undefined) {
      throw new HistoryEntryNotFoundError();
    }
    return { entry: line };
  }

  /** Gives back each field `entry` changed of `item`, out of the Trash, after AF-01's question. */
  private async undoFields(targets: UndoTargets, item: LocalItem, entry: HistoryEntry, options: UndoOptions) {
    const values: Record<string, unknown> = {};
    for (const [field, change] of Object.entries(entry.changes)) {
      if (!NOT_RESTORED.has(field)) {
        values[field] = change.old;
      }
    }
    if (Object.keys(values).length === 0) {
      throw new HistoryNothingToUndoError();
    }
    // AF-01: a field whose value is not the one the entry left was changed since.
    const current = valuesOf(item.body);
    if (options.anyway !== true) {
      const kind = this.kindOf(item);
      const names = await this.names(item);
      const changed: ChangedField[] = Object.keys(values)
        .sort()
        .filter((field) => canonicalJson(current[field] ?? null) !== canonicalJson(entry.changes[field]?.new ?? null))
        .map((field) => ({
          field,
          label: fieldLabel(kind, field, names),
          current: valueInWords(kind, field, current[field] ?? null, names),
          restored: valueInWords(kind, field, values[field] ?? null, names),
        }));
      if (changed.length > 0) {
        throw new HistoryChangedSinceError(changed);
      }
    }
    const id = item.itemId;
    switch (item.kind) {
      case WORK_ITEM_KIND:
        await targets.workItems.undoChanges(id, values, entry.id);
        return;
      case MILESTONE_KIND:
        await targets.milestones.undoChanges(id, values, entry.id);
        return;
      case PROJECT_KIND:
        await targets.projects.undoChanges(id, values, entry.id);
        return;
      case VIEW_KIND:
        await targets.views.undoChanges(id, values, entry.id);
        return;
      case COMMENT_KIND: {
        const body = values.body;
        if (typeof body !== 'string' || body === '') {
          throw new HistoryNothingToUndoError();
        }
        await targets.comments.edit(id, body, { undoes: entry.id });
        return;
      }
      default:
        throw new HistoryItemGoneError();
    }
  }

  /** Deletes `item` as its own deletion does: to the Trash, a view removed, a comment deleted (decision 3). */
  private async deleteItem(targets: UndoTargets, item: LocalItem, options: UndoOptions, mark: { undoes: string }) {
    const id = item.itemId;
    switch (item.kind) {
      case WORK_ITEM_KIND:
        await targets.workItems.deleteTask(id, mark);
        return;
      case MILESTONE_KIND:
        await targets.milestones.delete(id, mark);
        return;
      case PROJECT_KIND:
        await targets.projects.delete(
          id,
          {
            ...(options.workItems === undefined ? {} : { workItems: options.workItems }),
            ...(options.moveTo === undefined ? {} : { moveTo: options.moveTo }),
          },
          mark,
        );
        return;
      case VIEW_KIND:
        await targets.views.delete(id, mark);
        return;
      case COMMENT_KIND:
        await targets.comments.delete(id, mark);
        return;
      default:
        throw new HistoryItemGoneError();
    }
  }

  /** The entries kept this device holds: out of the Trash, not older than 1 year (AF-03). */
  private async kept(): Promise<HistoryEntry[]> {
    const cutoff = historyCutoff(this.clock.now());
    return (await this.options.history().all()).filter((entry) => entry.at >= cutoff);
  }

  /** The one of `kept` whose id is `given` or starts with it, in any case. */
  private named(kept: readonly HistoryEntry[], given: string): HistoryEntry {
    const found = matchingIds(kept, given, (entry) => entry.id);
    const [only] = found;
    if (only === undefined) {
      throw new HistoryEntryNotFoundError();
    }
    if (found.length > 1) {
      throw new HistoryEntryAmbiguousError(
        given.trim(),
        found.map((entry) => ({
          id: entry.id,
          kind: 'change',
          title: `${new Date(entry.at).toISOString()}: ${Object.keys(entry.changes).join(', ')}`,
        })),
      );
    }
    return only;
  }

  /** The kept entries `matches` takes, newest first, the first `limit` of them said. */
  private async page(
    matches: (entry: HistoryEntry) => boolean,
    limit: number,
    issueId: string | null,
  ): Promise<HistoryPage> {
    const kept = await this.kept();
    const all = kept.filter(matches).sort(newestFirst);
    const shown = all.slice(0, Math.max(0, limit));
    return { entries: await this.lines(shown, kept, issueId), more: all.length > shown.length };
  }

  /** `entries` said, `kept` telling which undid them; an issue's comments said as its, for the issue `issueId`. */
  private async lines(
    entries: readonly HistoryEntry[],
    kept: readonly HistoryEntry[],
    issueId: string | null,
  ): Promise<HistoryLine[]> {
    const undos = new Map<string, HistoryEntry>();
    for (const each of [...kept].sort(newestFirst).reverse()) {
      if (each.undoes !== undefined) {
        undos.set(each.undoes, each);
      }
    }
    const me = (await this.options.device())?.id.toLowerCase() ?? null;
    const devices = new Map<string, Promise<HistoryDevice>>();
    const deviceOf = (id: string) => {
      const key = id.toLowerCase();
      let found = devices.get(key);
      if (found === undefined) {
        found = this.options
          .devices(id)
          .catch(() => ({ name: 'another device', kind: null as DeviceKind | null, removed: false }))
          .then(({ name, kind, removed }) => ({
            id,
            name,
            agent: kind === 'Agent',
            removed: removed === true,
            current: key === me,
          }));
        devices.set(key, found);
      }
      return found;
    };
    const items = await this.options.items();
    const names = await this.names(null);
    const itemsSeen = new Map<string, Promise<{ item: HistoryItem; names: HistoryNames }>>();
    const itemOf = (id: string) => {
      let found = itemsSeen.get(id);
      if (found === undefined) {
        found = this.itemOf(items, id, kept, names);
        itemsSeen.set(id, found);
      }
      return found;
    };
    return Promise.all(
      entries.map(async (entry) => {
        const { item, names: itemNames } = await itemOf(entry.item);
        const undo = undos.get(entry.id);
        const comment =
          issueId !== null && entry.workItem !== undefined && entry.item !== issueId
            ? { id: entry.item, excerpt: item.name }
            : null;
        return {
          id: entry.id,
          item,
          device: await deviceOf(entry.device),
          at: new Date(entry.at),
          action: actionOf(entry, kindOfItem(item.kind)),
          undoing: undoingOf(entry, kindOfItem(item.kind)),
          changes: changesInWords(item.kind, entry.changes, itemNames),
          raw: entry.changes,
          comment,
          undoes: entry.undoes ?? null,
          undoneBy:
            undo === undefined ? null : { id: undo.id, at: new Date(undo.at), device: await deviceOf(undo.device) },
        };
      }),
    );
  }

  /** The item `id` as the history names it, with the names its entries' words need. */
  private async itemOf(
    items: { get(itemId: string): Promise<LocalItem | null> },
    id: string,
    kept: readonly HistoryEntry[],
    names: HistoryNames,
  ): Promise<{ item: HistoryItem; names: HistoryNames }> {
    const found = await this.itemNamed(items, id, kept, names);
    const project = found.item.projectId === null ? null : await items.get(found.item.projectId);
    const projectKey = project?.kind === PROJECT_KIND ? (readProjectRecord(project.body)?.key ?? null) : null;
    return { ...found, item: { ...found.item, projectKey } };
  }

  private async itemNamed(
    items: { get(itemId: string): Promise<LocalItem | null> },
    id: string,
    kept: readonly HistoryEntry[],
    names: HistoryNames,
  ): Promise<{ item: Omit<HistoryItem, 'projectKey'>; names: HistoryNames }> {
    const local = await items.get(id);
    const held = local === null || local.deleting === true ? null : local;
    const own = kept.filter((entry) => entry.item === id).sort(newestFirst);
    // A checklist line's text, for its tick's words: as the item has it, or as an entry last gave it.
    const subtasks = new Map(names.subtasks);
    for (const entry of [...own].reverse()) {
      for (const [field, change] of Object.entries(entry.changes)) {
        const line = /^subtask:(.*):text$/u.exec(field);
        const text = typeof change.new === 'string' ? change.new : typeof change.old === 'string' ? change.old : null;
        if (line !== null && text !== null) {
          subtasks.set(line[1] ?? '', text);
        }
      }
    }
    const itemNames = { ...names, subtasks };
    // Gone: named by what its entries last said of it.
    const said = (...fields: string[]) => {
      for (const entry of own) {
        for (const field of fields) {
          const change = entry.changes[field];
          const value = typeof change?.new === 'string' && change.new !== '' ? change.new : change?.old;
          if (typeof value === 'string' && value !== '') {
            return value;
          }
        }
      }
      return null;
    };
    const base = { id, exists: held !== null, inTrash: held?.trashedAt != null, number: null, issueId: null };
    if (held === null) {
      const kind = said('kind') === 'Issue' ? 'issue' : said('kind') === 'Task' ? 'task' : 'unknown';
      const name = said('title', 'name', 'body');
      return {
        item: { ...base, kind, name: name === null ? 'an item no longer here' : shortText(name), projectId: null },
        names: itemNames,
      };
    }
    switch (held.kind) {
      case WORK_ITEM_KIND: {
        const record = readWorkItemRecord(held.body);
        for (const line of record?.subtasks ?? []) {
          subtasks.set(line.id, line.text);
        }
        return {
          item: {
            ...base,
            kind: record?.kind === 'Issue' ? 'issue' : 'task',
            name: record?.title ?? said('title') ?? 'a work item',
            projectId: record?.project ?? null,
            number: record?.number ?? null,
          },
          names: itemNames,
        };
      }
      case MILESTONE_KIND: {
        const record = readMilestoneRecord(held.body);
        return {
          item: {
            ...base,
            kind: 'milestone',
            name: record?.title ?? 'a milestone',
            projectId: record?.project ?? null,
          },
          names: itemNames,
        };
      }
      case PROJECT_KIND: {
        const record = readProjectRecord(held.body);
        return {
          item: { ...base, kind: 'project', name: record?.name ?? 'a project', projectId: id },
          names: itemNames,
        };
      }
      case VIEW_KIND: {
        const record = readViewRecord(held.body);
        return {
          item: { ...base, kind: 'view', name: record?.name ?? 'a view', projectId: record?.project ?? null },
          names: itemNames,
        };
      }
      case COMMENT_KIND: {
        const record = readCommentRecord(held.body);
        const issue = record === null ? null : await items.get(record.workItem);
        const issueRecord = issue === null ? null : readWorkItemRecord(issue.body);
        const text = record !== null && record.body !== '' ? record.body : (said('body') ?? 'a comment');
        return {
          item: {
            ...base,
            exists: record?.deletedAt === null,
            kind: 'comment',
            name: shortText(text),
            projectId: issueRecord?.project ?? null,
            number: issueRecord?.number ?? null,
            issueId: record?.workItem ?? null,
          },
          names: itemNames,
        };
      }
      default:
        return { item: { ...base, kind: 'unknown', name: 'an item', projectId: null }, names: itemNames };
    }
  }

  /** What the words name by id in the vault this device holds: columns, projects, milestones and notes. */
  private async names(item: LocalItem | null): Promise<HistoryNames> {
    const items = await this.options.items();
    const columns = new Map<string, string>();
    for (const each of await items.ofKind(BOARD_COLUMN_KIND)) {
      const record = readBoardColumnRecord(each.body);
      if (record !== null) {
        columns.set(each.itemId, record.name);
      }
    }
    const projects = new Map<string, string>();
    for (const each of await items.ofKind(PROJECT_KIND)) {
      const record = readProjectRecord(each.body);
      if (record !== null) {
        projects.set(each.itemId, record.name);
      }
    }
    const milestones = new Map<string, string>();
    for (const each of await items.ofKind(MILESTONE_KIND)) {
      const record = readMilestoneRecord(each.body);
      if (record !== null) {
        milestones.set(each.itemId, record.title);
      }
    }
    const notes = new Map(
      (await items.files()).filter(({ path }) => isNotePath(path)).map(({ path, itemId }) => [itemId, path]),
    );
    const subtasks = new Map<string, string>();
    const record = item?.kind === WORK_ITEM_KIND ? readWorkItemRecord(item.body) : null;
    for (const line of record?.subtasks ?? []) {
      subtasks.set(line.id, line.text);
    }
    return { columns, projects, milestones, notes, subtasks };
  }

  /** How the history names the kind of `item`. */
  private kindOf(item: LocalItem): HistoryItemKind {
    switch (item.kind) {
      case WORK_ITEM_KIND:
        return readWorkItemRecord(item.body)?.kind === 'Issue' ? 'issue' : 'task';
      case MILESTONE_KIND:
        return 'milestone';
      case PROJECT_KIND:
        return 'project';
      case VIEW_KIND:
        return 'view';
      case COMMENT_KIND:
        return 'comment';
      default:
        return 'unknown';
    }
  }
}

/** The kind of record an item of the history's `kind` is. */
function kindOfItem(kind: HistoryItemKind): string {
  switch (kind) {
    case 'task':
    case 'issue':
      return WORK_ITEM_KIND;
    case 'milestone':
      return MILESTONE_KIND;
    case 'project':
      return PROJECT_KIND;
    case 'view':
      return VIEW_KIND;
    case 'comment':
      return COMMENT_KIND;
    default:
      return '';
  }
}
