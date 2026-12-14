import { MosaicError } from '../errors';
import { AmbiguousIdError, ID_PREFIX_LENGTH, matchingIds, type IdMatch } from '../id-prefix';
import { sameEntryName } from '../notes/entry-names';
import type { ProjectKind } from '../projects/project-records';
import { FOLDER_KIND, VAULT_FILE_KINDS, type ItemSummary } from '../sync/sync-items';

// The Trash (UC-51, FR-TR-02, FR-TR-03): what a deletion put there (UC-50), listed with when it went and how long it
// stays, and found again to be restored. An item is in the Trash while its revision has a trashed time; the remote
// purges it 30 days later (FR-TR-06, FR-TR-07, UC-53), and restoring it is the revision that clears that time.
//
// A folder deleted with its contents is one entry (UC-50 AF-01): every item that deletion took has the folder's one
// trashed time, so the folder item and the items under its path with that time are restored together, as they went.
// Its files are not restored one by one: the folder's structure comes back whole, and nothing of it is left behind to
// be purged on its own. A project deleted (UC-31) is one entry the same way, with its columns, views, issue counter and
// the work items deleted with it (Projects.trashEntries), under its name. A task deleted on its own (UC-33) is an entry
// of its own, under its title (WorkItems.trashEntries).

/** How many days an item stays in the Trash before it is purged (FR-TR-06, FR-TR-07). */
export const TRASH_DAYS = 30;

const DAY_MS = 86_400_000;

/**
 * The kinds `trashEntries` lists: the vault's files and folders. A project and its records are listed by
 * Projects.trashEntries, one entry each (UC-31), a task deleted on its own by WorkItems.trashEntries (UC-33), an event by
 * Events.trashEntries (UC-41), a milestone deleted on its own by Milestones.trashEntries (UC-65), and the vault's Trash
 * holds them all (VaultTrash). An issue or a milestone has its issue project restored with it, or one picked (AF-04,
 * AF-05). A note's pin (UC-24) never is, released with its note and purged with
 * it.
 */
export const TRASH_LISTED_KINDS: ReadonlySet<string> = new Set([...VAULT_FILE_KINDS, FOLDER_KIND]);

/** What a project's entry of the Trash says of it (UC-31): its kind, its key, and the work items deleted with it. */
export interface TrashedProject {
  kind: ProjectKind;
  key: string;
  workItems: number;
}

/**
 * What a task's or an issue's entry of the Trash says of it (UC-33 and UC-62 with UC-51): the project it was in, while
 * this device holds that project's record, in the Trash or not; whether restoring it puts it in the Inbox, as its
 * project is gone (AF-02), which an issue never is; and, for an issue, whether its issue project is in the Trash and
 * comes back with it (AF-04), or gone for good, so it needs an issue project picked to go into (AF-05).
 */
export interface TrashedTask {
  project: { id: string; name: string; key: string } | null;
  inbox: boolean;
  /** Whether it is an issue (UC-61). */
  issue: boolean;
  /** An issue whose issue project is in the Trash: restoring it restores the project with it (AF-04). */
  withProject: boolean;
  /** An issue whose issue project is gone for good: it is restored into an issue project picked (AF-05). */
  needsProject: boolean;
}

/**
 * What a milestone's entry of the Trash says of it (UC-65 with UC-51 AF-04, AF-05): the issue project it was in, while
 * this device holds that project's record, in the Trash or not; whether that project is in the Trash and comes back with
 * it (AF-04), or is gone for good, so it needs an issue project picked to go into (AF-05).
 */
export interface TrashedMilestone {
  project: { id: string; name: string; key: string } | null;
  withProject: boolean;
  needsProject: boolean;
}

/**
 * What an event's entry of the Trash says of it (UC-41 AF-02): its first day and its time on this device's calendar (null
 * all day), and whether it repeats.
 */
export interface TrashedEvent {
  date: string;
  time: string | null;
  repeats: boolean;
}

/** An entry of the Trash: an item, a folder with what was deleted with it, or a project with its records. */
export interface TrashEntry {
  /** The entry's item: the folder's, for a folder deleted with its contents. */
  id: string;
  kind: string;
  /** Where it was: its name, a vault path for a file or a folder. */
  path: string;
  /** When it was deleted: every item of the entry has this time. */
  trashedAt: Date;
  /** The paths of the files restored with it, itself included, sorted. */
  files: string[];
  /** The paths of the folders restored with it, a folder entry's own first among them, sorted. */
  folders: string[];
  /** Every item restored with it, itself included, by path; a project's last. */
  items: TrashedItem[];
  /** Set for a project's entry (kind `project`), whose path is the project's name. */
  project?: TrashedProject;
  /** Set for a task deleted on its own (kind `work-item`), whose path is its title. */
  task?: TrashedTask;
  /** Set for an event (kind `event`, UC-41), whose path is its title. */
  event?: TrashedEvent;
  /** Set for a milestone deleted on its own (kind `milestone`, UC-65), whose path is its title. */
  milestone?: TrashedMilestone;
}

/** An item of a Trash entry. */
export interface TrashedItem {
  itemId: string;
  kind: string;
  /** Where it was: its name. */
  path: string;
}

function itemOf(summary: ItemSummary): TrashedItem {
  return { itemId: summary.itemId, kind: summary.kind, path: summary.name };
}

/** How long an item stays in the Trash. */
export interface TrashTimeLeft {
  /** When it is due to be purged: 30 days after it was deleted. */
  purgeAt: Date;
  /** The days left until that day in the time zone, by the calendar: 0 on the day itself, and once it is due. */
  daysLeft: number;
  /** Whether it is due: past its 30 days, and purged by the next purge (UC-53). */
  expired: boolean;
}

/** The day `at` falls on in `timeZone`, counted in days since 1970-01-01. */
function calendarDay(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((each) => each.type === type)?.value);
  return Date.UTC(part('year'), part('month') - 1, part('day')) / DAY_MS;
}

/**
 * How long an item deleted at `trashedAt` stays in the Trash, `now`, counted by the calendar of `timeZone` (the device's
 * when not given): the User's days, so an item deleted late in the evening has the same days left the next morning as
 * one deleted that morning (FR-TR-02).
 */
export function trashTimeLeft(trashedAt: Date, now: Date, timeZone?: string): TrashTimeLeft {
  const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const purgeAt = new Date(trashedAt.getTime() + TRASH_DAYS * DAY_MS);
  const expired = now.getTime() >= purgeAt.getTime();
  const daysLeft = expired ? 0 : Math.max(0, calendarDay(purgeAt, zone) - calendarDay(now, zone));
  return { purgeAt, daysLeft, expired };
}

/**
 * Whether an item put in the Trash at `trashedAt` is due to be purged `now` (FR-TR-06, FR-TR-07): it has been there
 * more than 30 days, to the millisecond, as the server's purge counts (UC-53). Only instants are compared.
 */
export function purgeDue(trashedAt: Date, now: Date): boolean {
  return now.getTime() - trashedAt.getTime() > TRASH_DAYS * DAY_MS;
}

/** Whether `path` is `folder` or under it, compared without case (FR-NO-17). */
function within(path: string, folder: string): boolean {
  const segments = folder.split('/');
  const parts = path.split('/');
  return (
    parts.length >= segments.length && segments.every((segment, index) => sameEntryName(segment, parts[index] ?? ''))
  );
}

function byPath(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The Trash's entries from its items (`RecordStoreSyncItems.trashed`), those of the `listed` kinds: a folder item with
 * the items deleted with it (the same trashed time, under its path) as one entry, every other item as one of its own;
 * the latest deleted first, then by path.
 */
export function trashEntries(
  trashed: readonly ItemSummary[],
  listed: ReadonlySet<string> = TRASH_LISTED_KINDS,
): TrashEntry[] {
  const byTime = new Map<number, ItemSummary[]>();
  for (const item of trashed) {
    if (item.trashedAt !== null && listed.has(item.kind)) {
      const time = item.trashedAt.getTime();
      byTime.set(time, [...(byTime.get(time) ?? []), item]);
    }
  }
  const entries: TrashEntry[] = [];
  for (const [time, items] of byTime) {
    const folders = items.filter((item) => item.kind === FOLDER_KIND);
    const tops = folders.filter(
      (folder) =>
        !folders.some(
          (other) => other !== folder && within(folder.name, other.name) && !within(other.name, folder.name),
        ),
    );
    const grouped = new Set<ItemSummary>();
    for (const top of tops) {
      if (grouped.has(top)) {
        continue;
      }
      const members = items.filter((item) => !grouped.has(item) && within(item.name, top.name));
      for (const member of members) {
        grouped.add(member);
      }
      entries.push({
        id: top.itemId,
        kind: FOLDER_KIND,
        path: top.name,
        trashedAt: new Date(time),
        files: members
          .filter((member) => VAULT_FILE_KINDS.has(member.kind))
          .map((member) => member.name)
          .sort(byPath),
        folders: members
          .filter((member) => member.kind === FOLDER_KIND)
          .map((member) => member.name)
          .sort(byPath),
        items: members.map(itemOf).sort((a, b) => byPath(a.path, b.path)),
      });
    }
    for (const item of items.filter((each) => !grouped.has(each))) {
      entries.push({
        id: item.itemId,
        kind: item.kind,
        path: item.name,
        trashedAt: new Date(time),
        files: VAULT_FILE_KINDS.has(item.kind) ? [item.name] : [],
        folders: [],
        items: [itemOf(item)],
      });
    }
  }
  return entries.sort((a, b) => b.trashedAt.getTime() - a.trashedAt.getTime() || byPath(a.path, b.path));
}

/** Nothing in the Trash has the identifier or the path given. */
export class TrashEntryNotFoundError extends MosaicError {
  constructor(given: string) {
    super('trash-entry-not-found', `Nothing in the Trash matches “${given}”.`);
  }
}

/** What is done to the entry found: restored (UC-51) or deleted permanently (UC-52), which a refusal names. */
export type TrashAction = 'restore' | 'delete';

/** The path given is that of more than one entry of the Trash: deleted there more than once. */
export class TrashEntryAmbiguousError extends AmbiguousIdError {
  constructor(given: string, matches: readonly IdMatch[], action: TrashAction = 'restore') {
    super(
      'trash-entry-ambiguous',
      `${String(matches.length)} items in the Trash match “${given}”: give the identifier of the one to ${action}.`,
      matches,
    );
  }
}

/** What was given went to the Trash with its folder (UC-50 AF-01), which is restored, or deleted, whole. */
export class TrashEntryInFolderError extends MosaicError {
  constructor(
    readonly path: string,
    readonly folder: string,
    action: TrashAction = 'restore',
  ) {
    super('trash-entry-in-folder', `“${path}” went to the Trash with the folder “${folder}”: ${action} the folder.`);
  }
}

/**
 * A project was picked to restore an entry into, which goes back where it was: only an issue or a milestone whose issue
 * project is gone for good is restored into one picked (UC-51 AF-05).
 */
export class TrashProjectNotNeededError extends MosaicError {
  constructor() {
    super(
      'trash-project-not-needed',
      'That goes back where it was: only an issue or a milestone whose issue project is gone for good is restored into a project picked.',
    );
  }
}

/** What was given went to the Trash with its project (UC-31), which is restored, or deleted, whole. */
export class TrashEntryInProjectError extends MosaicError {
  constructor(
    readonly project: string,
    action: TrashAction = 'restore',
  ) {
    super('trash-entry-in-project', `That went to the Trash with the project “${project}”: ${action} the project.`);
  }
}

/**
 * The entry `given` names among `entries`: by its identifier, in any case, or by where it was, in any case and with
 * either slash. An item deleted with its folder is restored, or deleted permanently, with it: naming it says which
 * folder; one deleted with its project, which project. `action` is what the refusals say to do.
 */
export function findTrashEntry(
  entries: readonly TrashEntry[],
  given: string,
  action: TrashAction = 'restore',
): TrashEntry {
  const id = given.trim().toLowerCase();
  const byId = entries.find((entry) => entry.id.toLowerCase() === id);
  if (byId !== undefined) {
    return byId;
  }
  const wanted = given.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '');
  const byName = entries.filter((entry) => sameEntryName(entry.path, wanted));
  // By the start of its id too (FR-CL-05): a path and an id start naming different entries is ambiguous.
  const byPrefix =
    byName.length === 0 || id.length >= ID_PREFIX_LENGTH ? matchingIds(entries, given, (entry) => entry.id) : [];
  const found = [...byName, ...byPrefix.filter((entry) => !byName.includes(entry))];
  if (found.length > 1) {
    throw new TrashEntryAmbiguousError(
      wanted,
      found.map((entry) => ({ id: entry.id, kind: entry.kind, title: entry.path })),
      action,
    );
  }
  const [only] = found;
  if (only !== undefined) {
    return only;
  }
  for (const entry of entries) {
    const inner = entry.items.find((item) => item.itemId.toLowerCase() === id || sameEntryName(item.path, wanted));
    if (inner !== undefined) {
      if (entry.project !== undefined) {
        throw new TrashEntryInProjectError(entry.path, action);
      }
      throw new TrashEntryInFolderError(inner.path, entry.path, action);
    }
  }
  throw new TrashEntryNotFoundError(wanted);
}
