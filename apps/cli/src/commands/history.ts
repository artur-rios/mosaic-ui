import {
  DeviceAmbiguousError,
  matchingIds,
  AGENT_CANNOT_UNDO,
  HISTORY_PAGE,
  HistoryChangedSinceError,
  HistoryReview,
  IssueProjectNeededError,
  MosaicError,
  ProjectNotFoundError,
  storedSigningDevice,
  type HistoryDevice,
  type HistoryItem,
  type HistoryLine,
  type HistoryPage,
  type Projects,
  type UndoOptions,
} from '@mosaic/core';

import { UsageError } from '../output';
import type { Services } from '../services';
import { uploaded } from './note';
import { deletionChoice, pulled, settled, vaultProjectsOver } from './project';
import { openSync, type OpenedSync } from './sync';
import { IssueProjectOptionNeededError, trashOver } from './trash';
import { refuseAgent, requireKeys } from './task';

type Warn = (code: string, message: string) => void;

/** A device as `mosaic history … --json` names it (UC-69, FR-HI-02): kept within a major version (NFR-24). */
export interface HistoryDeviceReport {
  id: string;
  /** Its name on the device list; "another device" when the list does not name it, or cannot be read. */
  name: string;
  agent: boolean;
  /** Whether it was removed from the vault since. */
  removed: boolean;
  /** Whether it is this CLI. */
  current: boolean;
}

/** The item an entry is about. */
export interface HistoryItemReport {
  id: string;
  kind: 'task' | 'issue' | 'milestone' | 'project' | 'view' | 'comment' | 'unknown';
  /** Its title or name now; when it is gone, the last one its entries gave it; a comment's text, shortened. */
  name: string;
  /** An issue's reference, `app#12`, or a comment's issue's; null for the others and a draft. */
  reference: string | null;
  /** Whether this device holds it: false once it was deleted permanently (or, a comment, deleted). */
  exists: boolean;
  inTrash: boolean;
}

/** An entry of the history. */
export interface HistoryEntryReport {
  /** Its id: `mosaic history undo` takes it, or its start. */
  id: string;
  item: HistoryItemReport;
  device: HistoryDeviceReport;
  /** When the change was made, ISO 8601. */
  at: string;
  action: 'created' | 'changed' | 'deleted' | 'restored';
  /** What undoing it does to the item. */
  undoing: 'deletes' | 'restores' | 'changes';
  /** Each field it changed, in words, a Markdown text shortened. */
  changes: { field: string; label: string; old: string; new: string }[];
  /** An issue's history: the comment an entry of one of its comments is about. */
  comment: { id: string; excerpt: string } | null;
  /** The entry this one undoes; null for any other change. */
  undoes: string | null;
  /** The latest undo of this entry: its id, when and by which device; null while it is not undone. */
  undoneBy: { id: string; at: string; device: HistoryDeviceReport } | null;
}

/** `mosaic history <item> --json`'s shape (UC-69 step 1, FR-HI-02). */
export interface ItemHistoryReport {
  item: HistoryItemReport;
  /** Newest first, the first --limit of them. */
  entries: HistoryEntryReport[];
  /** Whether older entries are kept beyond them. */
  more: boolean;
}

/** `mosaic history device <device> --json`'s shape (UC-69 step 1, FR-HI-03). */
export interface DeviceHistoryReport {
  device: HistoryDeviceReport;
  entries: HistoryEntryReport[];
  more: boolean;
}

/** `mosaic history undo <entry> --json`'s shape (UC-69 steps 2 and 3, FR-HI-04). */
export interface HistoryUndoneReport {
  /** The entry undone, as it is listed now: its `undoneBy` names the undo. */
  undone: HistoryEntryReport;
  /** Whether the undo was uploaded; false when it waits on this device for the next sync. */
  synced: boolean;
}

/** What `mosaic history` lists: an item, as its own command addresses it, or a device. */
export type HistorySubject =
  | { kind: 'task' | 'issue'; task: string }
  | { kind: 'milestone'; project: string; milestone: string }
  | { kind: 'project'; project: string }
  | { kind: 'view'; project: string; view: string };

/** No device whose changes the history keeps has this id, or one starting with it, nor this name. */
export class HistoryDeviceNotFoundError extends MosaicError {
  constructor() {
    super(
      'history-device-not-found',
      'No device whose changes the history keeps has this id or name: see `mosaic device list`.',
    );
  }
}

/** The undo's deletion was not confirmed at the terminal: nothing changed. */
export class HistoryUndoCancelledError extends MosaicError {
  constructor() {
    super('history-undo-cancelled', 'The change was not undone.');
  }
}

/** A `--limit` of at least 1, 50 when absent (FR-HI-02, FR-HI-03). */
function limitOf(given: string | undefined): number {
  if (given === undefined) {
    return HISTORY_PAGE;
  }
  const limit = Number(given);
  if (!Number.isInteger(limit) || limit < 1) {
    throw new UsageError('--limit takes a whole number of entries, 1 or more.');
  }
  return limit;
}

interface OverHistory {
  opened: OpenedSync;
  review: HistoryReview;
  vault: ReturnType<typeof vaultProjectsOver>;
}

/**
 * Runs `work` over the vault's history after one sync, so it lists what every device recorded; unreachable, as this
 * device last synced it, a warning saying so. An agent device holds its projects' items' entries only.
 */
async function overHistory<T>(
  services: Services,
  warn: Warn,
  work: (over: OverHistory) => Promise<T>,
  before?: (opened: OpenedSync) => Promise<void>,
): Promise<T> {
  const opened = await openSync(services, warn, 'sync the history');
  try {
    await requireKeys(opened);
    await before?.(opened);
    await pulled(opened.engine, warn);
    const vault = vaultProjectsOver(opened);
    await settled(opened, vault.projects);
    const trash = trashOver(opened, vault);
    const review = new HistoryReview({
      history: () => vault.history,
      items: () => Promise.resolve(opened.items),
      devices: (deviceId) => opened.engine.deviceOf(deviceId),
      device: () => storedSigningDevice(opened.storage),
      keys: opened.contentKeys,
      targets: () => ({
        workItems: vault.workItems,
        milestones: vault.milestones,
        projects: vault.projects,
        views: vault.views,
        comments: vault.comments,
        trash,
      }),
    });
    return await work({ opened, review, vault });
  } finally {
    opened.close();
  }
}

function deviceReport(device: HistoryDevice): HistoryDeviceReport {
  return { ...device };
}

async function itemReport(projects: Projects, item: HistoryItem): Promise<HistoryItemReport> {
  let reference: string | null = null;
  if (item.number !== null && item.projectId !== null) {
    const project = await projects.get(item.projectId);
    reference = project === null ? null : `${project.key}#${String(item.number)}`;
  }
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    reference,
    exists: item.exists,
    inTrash: item.inTrash,
  };
}

async function entryReport(projects: Projects, line: HistoryLine): Promise<HistoryEntryReport> {
  return {
    id: line.id,
    item: await itemReport(projects, line.item),
    device: deviceReport(line.device),
    at: line.at.toISOString(),
    action: line.action,
    undoing: line.undoing,
    changes: line.changes.map((change) => ({ ...change })),
    comment: line.comment === null ? null : { ...line.comment },
    undoes: line.undoes,
    undoneBy:
      line.undoneBy === null
        ? null
        : { id: line.undoneBy.id, at: line.undoneBy.at.toISOString(), device: deviceReport(line.undoneBy.device) },
  };
}

async function entriesReport(projects: Projects, page: HistoryPage): Promise<HistoryEntryReport[]> {
  return Promise.all(page.entries.map((line) => entryReport(projects, line)));
}

/** The id of the item `subject` names, as its own command finds it. */
async function itemIdOf({ vault }: OverHistory, subject: HistorySubject): Promise<string> {
  switch (subject.kind) {
    case 'task':
      return (await vault.workItems.findTask(subject.task)).id;
    case 'issue':
      return (await vault.workItems.findIssue(subject.task)).id;
    case 'milestone':
      return (await vault.milestones.find(subject.project, subject.milestone)).id;
    case 'project': {
      const project = await vault.projects.get(subject.project);
      if (project === null) {
        throw new ProjectNotFoundError();
      }
      return project.id;
    }
    case 'view': {
      const project = await vault.projects.get(subject.project);
      if (project === null) {
        throw new ProjectNotFoundError();
      }
      return (await vault.views.find(project.id, subject.view)).id;
    }
  }
}

/**
 * `mosaic history task|issue|milestone|project|view …` (UC-69 step 1, FR-HI-02): the item's history after one sync,
 * newest first, each entry with its id, device (marked when an agent's), time and the fields it changed in words; an
 * issue's with its comments', each saying which comment. The first --limit entries, 50 when absent; none older than a
 * year (AF-03). An agent device reads its projects' items' history.
 */
export async function itemHistory(
  services: Services,
  warn: Warn,
  options: { subject: HistorySubject; limit?: string },
): Promise<ItemHistoryReport> {
  const limit = limitOf(options.limit);
  return overHistory(services, warn, async (over) => {
    const itemId = await itemIdOf(over, options.subject);
    const page = await over.review.itemHistory(itemId, { limit });
    return {
      item: await itemReport(over.vault.projects, await over.review.item(itemId)),
      entries: await entriesReport(over.vault.projects, page),
      more: page.more,
    };
  });
}

/**
 * `mosaic history device <device>` (UC-69 step 1, FR-HI-03): the changes the device, by its id, the start of it or its
 * name, made across the vault, as far as this device holds them, newest first, each naming its item; the first --limit,
 * 50 when absent; none older than a year. An agent device lists them in its projects only.
 */
export async function deviceHistory(
  services: Services,
  warn: Warn,
  options: { device: string; limit?: string },
): Promise<DeviceHistoryReport> {
  const limit = limitOf(options.limit);
  return overHistory(services, warn, async ({ opened, review, vault }) => {
    const wanted = options.device.trim().toLowerCase();
    const seen = await review.devicesSeen();
    const named: string[] = [];
    for (const id of seen) {
      const { name } = await opened.engine.deviceOf(id);
      if (name.toLowerCase() === wanted) {
        named.push(id);
      }
    }
    const matching = named.length > 0 ? named : matchingIds(seen, options.device, (id) => id);
    const [deviceId] = matching;
    if (wanted === '' || deviceId === undefined) {
      throw new HistoryDeviceNotFoundError();
    }
    if (matching.length > 1) {
      const matches = [];
      for (const id of matching) {
        matches.push({ id, kind: 'device', title: (await opened.engine.deviceOf(id)).name });
      }
      throw new DeviceAmbiguousError(options.device.trim(), matches);
    }
    const page = await review.deviceChanges(deviceId, { limit });
    const device = page.entries[0]?.device ?? {
      id: deviceId,
      ...(await opened.engine.deviceOf(deviceId)),
      agent: false,
      removed: false,
      current: false,
    };
    return {
      device: deviceReport({
        id: device.id,
        name: device.name,
        agent: device.agent,
        removed: device.removed,
        current: device.current,
      }),
      entries: await entriesReport(vault.projects, page),
      more: page.more,
    };
  });
}

/** `mosaic history undo`'s options. */
export interface UndoHistoryOptions {
  entry: string;
  /** --anyway: restore the fields changed since too (AF-01). */
  anyway?: boolean;
  /** --project: the issue project an issue or a milestone whose own is gone for good goes into (UC-51 AF-05). */
  project?: string;
  /** --tasks, --issues: a project's work items, when undoing its creation deletes it (UC-31). */
  tasks?: 'inbox' | 'trash';
  issues?: string;
  /** --yes: delete without asking, when the undo deletes the item. */
  yes?: boolean;
  /** False with --no-input. */
  input: boolean;
}

/**
 * `mosaic history undo <entry>` (UC-69 steps 2 and 3, FR-HI-04): undoes the entry, by its id or the start of it, after
 * one sync, on a full device: the opposite change of every field it changed, through the item's own path, recorded as an
 * entry naming it; then one sync to upload it. A field changed since is named, exit 8, unless --anyway (AF-01); undoing a
 * creation deletes the item, confirmed at a terminal or with --yes; a deleted comment is written back (AF-02). A value the
 * item no longer allows is refused with its own error, nothing saved. An agent device is refused, exit 8 (AF-04).
 */
export async function undoHistory(
  services: Services,
  warn: Warn,
  options: UndoHistoryOptions,
): Promise<HistoryUndoneReport> {
  return overHistory(
    services,
    warn,
    async ({ opened, review, vault }) => {
      const entry = await review.find(options.entry);
      const undo: UndoOptions = {
        ...(options.anyway === true ? { anyway: true } : {}),
        ...(options.project === undefined ? {} : { project: options.project }),
      };
      if (entry.undoing === 'deletes') {
        if (entry.item.kind === 'project' && entry.item.exists && !entry.item.inTrash) {
          const choice = await deletionChoice(
            await vault.projects.deletion(entry.item.id),
            { ...options, input: options.input },
            services.terminal,
          );
          Object.assign(
            undo,
            choice.workItems === undefined ? {} : { workItems: choice.workItems },
            choice.moveTo === undefined ? {} : { moveTo: choice.moveTo },
          );
        }
        if (options.yes !== true) {
          await confirmDeletion(services, options.input, entry);
        }
      }
      const done = await review.undo(entry.id, undo).catch((error: unknown) => {
        if (error instanceof IssueProjectNeededError) {
          throw new IssueProjectOptionNeededError();
        }
        if (error instanceof HistoryChangedSinceError) {
          throw new ChangedSinceOptionError(error);
        }
        throw error;
      });
      return {
        undone: await entryReport(vault.projects, done.entry),
        synced: await uploaded(opened.engine, warn, 'saved', 'change'),
      };
    },
    (opened) => refuseAgent(opened, AGENT_CANNOT_UNDO),
  );
}

/** AF-01 on the CLI: the fields changed since, each with its value now and the one restored, and the option to pass. */
export class ChangedSinceOptionError extends MosaicError {
  constructor(readonly changed: HistoryChangedSinceError) {
    super(
      changed.code,
      `Changed since this change: ${changed.fields
        .map((field) => `${field.label} (now ${quoted(field.current)}, restored ${quoted(field.restored)})`)
        .join('; ')}. Pass --anyway to restore ${changed.fields.length === 1 ? 'it' : 'them'} too.`,
    );
  }
}

function quoted(value: unknown): string {
  return `"${String(value)}"`;
}

async function confirmDeletion(services: Services, input: boolean, entry: HistoryLine): Promise<void> {
  if (!input || !services.terminal.interactive) {
    throw new UsageError(
      'Undoing this change deletes the item, and asks you to confirm. Pass --yes to do it without asking.',
    );
  }
  const where = entry.item.kind === 'comment' ? 'It leaves the thread' : 'It goes to the Trash';
  const answer = await services.terminal.ask(
    `Undoing this change deletes the ${entry.item.kind} "${entry.item.name}". ${where}. [y/N] `,
  );
  if (!/^y(es)?$/iu.test(answer.trim())) {
    throw new HistoryUndoCancelledError();
  }
}

/** An entry's id as listed: its first 8 characters, as tasks' are. */
function shortId(id: string): string {
  return id.slice(0, 8);
}

function deviceInWords(device: HistoryDeviceReport): string {
  const name = device.removed
    ? `${device.name} (removed)`
    : device.agent
      ? `${device.name} (agent device)`
      : device.name;
  return device.current ? `${name}, this device` : name;
}

function itemInWords(item: HistoryItemReport): string {
  const name = item.reference === null ? `"${item.name}"` : `${item.reference} "${item.name}"`;
  const state = !item.exists ? ' (no longer here)' : item.inTrash ? ' (in the Trash)' : '';
  return `${item.kind === 'unknown' ? 'item' : item.kind} ${name}${state}`;
}

const ACTION_WORDS: Readonly<Record<HistoryEntryReport['action'], string>> = {
  created: 'Created',
  changed: 'Changed',
  deleted: 'Deleted',
  restored: 'Restored',
};

function entryLines(entry: HistoryEntryReport, withItem: boolean): string[] {
  const at = entry.at.replace(/\.\d+Z$/u, 'Z');
  const about = withItem
    ? ` ${itemInWords(entry.item)}`
    : entry.comment === null
      ? ''
      : ` comment ${shortId(entry.comment.id)} "${entry.comment.excerpt}"`;
  const lines = [`${shortId(entry.id)}  ${at}  ${deviceInWords(entry.device)}: ${ACTION_WORDS[entry.action]}${about}`];
  if (entry.undoes !== null) {
    lines.push(`    undoes ${shortId(entry.undoes)}`);
  }
  for (const change of entry.changes) {
    lines.push(`    ${change.label}: ${change.old} → ${change.new}`);
  }
  if (entry.undoneBy !== null) {
    lines.push(`    undone by ${shortId(entry.undoneBy.id)}, ${deviceInWords(entry.undoneBy.device)}`);
  }
  return lines;
}

function more(report: { entries: unknown[]; more: boolean }): string[] {
  return report.more
    ? ['', `Older changes are kept: pass --limit ${String(report.entries.length + HISTORY_PAGE)} to see more.`]
    : [];
}

export function formatItemHistory(report: ItemHistoryReport): string {
  const title = itemInWords(report.item);
  if (report.entries.length === 0) {
    return `The history of ${title}: no changes kept.`;
  }
  return [
    `The history of ${title}, newest first:`,
    ...report.entries.flatMap((entry) => ['', ...entryLines(entry, false)]),
    ...more(report),
  ].join('\n');
}

export function formatDeviceHistory(report: DeviceHistoryReport): string {
  const title = `The changes by ${deviceInWords(report.device)}`;
  if (report.entries.length === 0) {
    return `${title}: none kept.`;
  }
  return [
    `${title}, newest first:`,
    ...report.entries.flatMap((entry) => ['', ...entryLines(entry, true)]),
    ...more(report),
  ].join('\n');
}

export function formatHistoryUndone(report: HistoryUndoneReport): string {
  const undo = report.undone.undoneBy;
  const done = `Undid change ${shortId(report.undone.id)} of ${itemInWords(report.undone.item)}${
    undo === null ? '' : ` (change ${shortId(undo.id)})`
  }`;
  return report.synced ? `${done}, and uploaded it.` : `${done}.`;
}
