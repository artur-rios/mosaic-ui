import { AgentDeviceRefusedError } from '../accounts/errors';
import { systemClock, type Clock } from '../platform/clock';
import { ItemChangedError, type ItemChangeInput } from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import { randomUuid } from '../vault/content-keys';
import { AGENT_CANNOT_RENAME_PROJECTS } from '../vault/project-content-keys';
import {
  checkProjectKey,
  checkProjectName,
  INBOX_KEY,
  INBOX_NAME,
  numberedProjectKey,
  numberedProjectName,
  ProjectKeyRequiredError,
  ProjectKeyReservedError,
  ProjectKeyTakenError,
  ProjectNameReservedError,
  ProjectNameTakenError,
  ProjectNotFoundError,
  sameProjectName,
  suggestProjectKey,
} from './project-names';
import {
  BOARD_COLUMN_KIND,
  changeRecord,
  ISSUE_COUNTER_KIND,
  PROJECT_KIND,
  readBoardColumnRecord,
  readProjectRecord,
  readViewRecord,
  VIEW_KIND,
  writeBoardColumnRecord,
  writeIssueCounterRecord,
  writeProjectRecord,
  writeViewRecord,
  type ProjectKind,
  type ProjectRecord,
  type ViewType,
} from './project-records';

/** A project as the projects list shows it (FR-PJ-09). */
export interface Project {
  /** Its item's identifier, which its columns, views and work items name. */
  id: string;
  kind: ProjectKind;
  name: string;
  key: string;
  inbox: boolean;
  contentKeyId: string;
  createdAt: number;
  /** Its work items not done: none until work items exist (UC-32). */
  openWorkItems: number;
}

/** A column of a project's board, first to last. */
export interface BoardColumn {
  id: string;
  name: string;
  position: number;
}

/** A project's board: its columns and the board view it is shown through (FR-VW-02). */
export interface ProjectBoard {
  project: Project;
  view: { id: string; name: string; type: ViewType } | null;
  columns: BoardColumn[];
}

export interface CreateProject {
  kind: ProjectKind;
  name: string;
  /** The key the User chose; the one suggested from the name when absent. */
  key?: string;
}

/** A project's new name, its new key, or both (UC-29): what is absent stays as it is. */
export interface RenameProject {
  name?: string;
  key?: string;
}

/** The columns a new project starts with (FR-PJ-04): the last holds what is done. */
export const NEW_PROJECT_COLUMNS: Readonly<Record<ProjectKind, readonly string[]>> = {
  Normal: ['To do', 'Doing', 'Done'],
  Issue: ['To do', 'Doing', 'Closed'],
};

/** The view a new project starts with (FR-VW-02). */
export const NEW_PROJECT_VIEW = 'Board';

export interface ProjectsOptions {
  items: () => Promise<{ ofKind(kind: string): Promise<LocalItem[]> }>;
  sync: { save(change: ItemChangeInput): Promise<LocalItem> };
  /**
   * Makes a new project's content key (FR-VK-15), and refuses a device that may not change a project's record, an agent
   * device's included (§7): ProjectContentKeys.
   */
  keys: { create(projectId: string): Promise<string>; requireFullDevice(refusal: string): Promise<void> };
  clock?: Clock;
  newId?: () => string;
}

interface Held {
  item: LocalItem;
  record: ProjectRecord;
}

/** How many times a rename is made again over a project a sync changed meanwhile, before it gives up. */
const RENAME_TRIES = 3;

/**
 * Refuses a name or key another project has (UC-28 AF-02 and AF-03, UC-29 AF-01 and AF-02), or the Inbox's, which no
 * other project takes even once the Inbox is renamed (§4.10). `project` is the project being renamed, whose own name and
 * key are free to it; null for a new one.
 */
function checkFree(projects: readonly Project[], project: Project | null, name: string, key: string): void {
  const others = projects.filter((each) => each.id !== project?.id);
  // The Inbox takes its name and key back; a project that had one of them before they were left to it may keep it.
  const inbox = project?.inbox === true;
  if (others.some((other) => sameProjectName(other.name, name))) {
    throw new ProjectNameTakenError();
  }
  if (!inbox && sameProjectName(name, INBOX_NAME) && !(project !== null && sameProjectName(name, project.name))) {
    throw new ProjectNameReservedError();
  }
  if (others.some((other) => other.key === key)) {
    throw new ProjectKeyTakenError();
  }
  if (!inbox && key === INBOX_KEY && key !== project?.key) {
    throw new ProjectKeyReservedError();
  }
}

/** Inbox first (FR-PJ-03), then by name ignoring case, then by key. */
function byPlace(a: Project, b: Project): number {
  if (a.inbox !== b.inbox) {
    return a.inbox ? -1 : 1;
  }
  const left = a.name.normalize('NFC').toLowerCase();
  const right = b.name.normalize('NFC').toLowerCase();
  if (left !== right) {
    return left < right ? -1 : 1;
  }
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/** Which of two projects keeps a name or key both have: the Inbox, then the earlier created, then the lower id. */
function bySeniority(a: Held, b: Held): number {
  if (a.record.inbox !== b.record.inbox) {
    return a.record.inbox ? -1 : 1;
  }
  if (a.record.createdAt !== b.record.createdAt) {
    return a.record.createdAt - b.record.createdAt;
  }
  return a.item.itemId < b.item.itemId ? -1 : a.item.itemId > b.item.itemId ? 1 : 0;
}

/**
 * The names and keys the projects settle on (FR-PJ-01, FR-PJ-11): every project keeps its own, except one whose name
 * or key an older project has, ignoring case, which takes the next numbered one no other project has (`Work 2`,
 * `work-2`). Two devices offline can each create a project with the same name or key; once both sync, every device
 * reaches the same answer from the same records, so they agree without asking each other (as a note's numbered name
 * does, FR-SY-28). The Inbox never yields.
 */
function settled(held: readonly Held[]): Map<string, { name: string; key: string }> {
  const names = held.map(({ record }) => record.name.normalize('NFC').toLowerCase());
  const keys = held.map(({ record }) => record.key);
  const usedNames = new Set(names);
  const usedKeys = new Set(keys);
  const keptNames = new Set<string>();
  const keptKeys = new Set<string>();
  const result = new Map<string, { name: string; key: string }>();
  for (const { item, record } of [...held].sort(bySeniority)) {
    let { name, key } = record;
    if (keptNames.has(name.normalize('NFC').toLowerCase())) {
      for (let n = 2; ; n++) {
        const candidate = numberedProjectName(record.name, n);
        const compared = candidate.normalize('NFC').toLowerCase();
        if (!usedNames.has(compared) && !keptNames.has(compared)) {
          name = candidate;
          break;
        }
      }
    }
    if (keptKeys.has(key)) {
      for (let n = 2; ; n++) {
        const candidate = numberedProjectKey(record.key, n);
        if (!usedKeys.has(candidate) && !keptKeys.has(candidate)) {
          key = candidate;
          break;
        }
      }
    }
    keptNames.add(name.normalize('NFC').toLowerCase());
    keptKeys.add(key);
    result.set(item.itemId, { name, key });
  }
  return result;
}

/**
 * The vault's projects (UC-28, UC-29): listing them, reading a project's board, creating one with its own content key, its
 * columns, its board view and, for an issue project, its issue counter, every one a record synced as an item of its own
 * (project-records.ts), and renaming one or giving it another key. A project in the Trash is outside the vault: its name and key are free (UC-31 restores it under
 * a numbered one when they are taken by then).
 */
export class Projects {
  private readonly clock: Clock;
  private readonly newId: () => string;
  private changing: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: ProjectsOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
  }

  /** The project records out of the Trash this version reads. */
  private async held(): Promise<Held[]> {
    const items = await this.options.items();
    const held: Held[] = [];
    for (const item of await items.ofKind(PROJECT_KIND)) {
      const record = item.trashedAt === null ? readProjectRecord(item.body) : null;
      if (record !== null) {
        held.push({ item, record });
      }
    }
    return held;
  }

  /** The projects, each under the name and key it settles on: the Inbox first, then by name ignoring case. */
  async list(): Promise<Project[]> {
    const held = await this.held();
    const names = settled(held);
    return held
      .map(({ item, record }) => {
        const { name, key } = names.get(item.itemId) ?? record;
        return {
          id: item.itemId,
          kind: record.kind,
          name,
          key,
          inbox: record.inbox,
          contentKeyId: record.contentKeyId,
          createdAt: record.createdAt,
          openWorkItems: 0,
        };
      })
      .sort(byPlace);
  }

  /** The project with the key or identifier `keyOrId`; null when there is none out of the Trash. */
  async get(keyOrId: string): Promise<Project | null> {
    return (await this.list()).find((project) => project.key === keyOrId || project.id === keyOrId) ?? null;
  }

  /** The board of the project with the key or identifier `keyOrId`: its columns first to last; null without one. */
  async board(keyOrId: string): Promise<ProjectBoard | null> {
    const project = await this.get(keyOrId);
    if (project === null) {
      return null;
    }
    const items = await this.options.items();
    const columns: BoardColumn[] = [];
    for (const item of await items.ofKind(BOARD_COLUMN_KIND)) {
      const record = item.trashedAt === null ? readBoardColumnRecord(item.body) : null;
      if (record?.project === project.id) {
        columns.push({ id: item.itemId, name: record.name, position: record.position });
      }
    }
    columns.sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let view: ProjectBoard['view'] = null;
    let viewPosition = Infinity;
    for (const item of await items.ofKind(VIEW_KIND)) {
      const record = item.trashedAt === null ? readViewRecord(item.body) : null;
      if (record?.project === project.id && record.type === 'Board' && record.position < viewPosition) {
        view = { id: item.itemId, name: record.name, type: record.type };
        viewPosition = record.position;
      }
    }
    return { project, view, columns };
  }

  /** The key suggested for `name` (step 2): from the name, numbered when another project has it. */
  async suggestKey(name: string): Promise<string> {
    return suggestProjectKey(
      name,
      (await this.list()).map((project) => project.key),
    );
  }

  /**
   * Creates a project (step 3): checks its name and key (AF-01 to AF-03, each refused saying why), makes its content key
   * (AgentDeviceRefusedError on an agent device, AF-04), then saves its columns, its board view, an issue project's
   * counter and the project itself, each encrypted with that key, to sync. One at a time, so two at once never share
   * a name.
   */
  create(input: CreateProject): Promise<Project> {
    return this.oneAtATime(() => this.createNow(input));
  }

  /**
   * Renames the project with the key or identifier `keyOrId`, gives it another key, or both (UC-29, FR-PJ-02,
   * FR-PJ-11): AgentDeviceRefusedError on an agent device, which renames no project (§7), ProjectNotFoundError without
   * one, and each name or key refused saying why (AF-01, AF-02), its own being free to it. Only the fields that change
   * are saved, at this device's time, so another device's change to another field survives the merge (FR-SY-06), and so
   * does the Inbox's renaming over the records every device made at the time 0. Its columns, views and work items name it
   * by identifier: once its key changes, the new key alone addresses it and its issues. One change of projects at a time,
   * as creating is.
   */
  rename(keyOrId: string, changes: RenameProject): Promise<Project> {
    return this.oneAtATime(() => this.renameNow(keyOrId, changes));
  }

  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.changing.then(work, work);
    this.changing = next.catch(() => undefined);
    return next;
  }

  private async renameNow(keyOrId: string, changes: RenameProject): Promise<Project> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_RENAME_PROJECTS);
    for (let tries = 1; ; tries++) {
      const projects = await this.list();
      const project = projects.find((each) => each.key === keyOrId || each.id === keyOrId);
      const held =
        project === undefined ? undefined : (await this.held()).find(({ item }) => item.itemId === project.id);
      if (project === undefined || held === undefined) {
        throw new ProjectNotFoundError();
      }
      const name = changes.name === undefined ? project.name : checkProjectName(changes.name);
      const key = changes.key ?? project.key;
      checkProjectKey(key);
      checkFree(projects, project, name, key);
      const changed: Record<string, unknown> = {};
      if (name !== held.record.name) {
        changed.name = name;
      }
      if (key !== held.record.key) {
        changed.key = key;
      }
      if (Object.keys(changed).length === 0) {
        return project;
      }
      try {
        await this.options.sync.save({
          itemId: held.item.itemId,
          kind: PROJECT_KIND,
          name: PROJECT_KIND,
          contentKeyId: held.item.contentKeyId,
          body: changeRecord(held.item.body, changed, this.clock.now().getTime()),
          expectedBody: held.item.body,
        });
      } catch (error) {
        // Changed by a sync since it was read: checked and made again over the project as it is now.
        if (error instanceof ItemChangedError && tries < RENAME_TRIES) {
          continue;
        }
        throw error;
      }
      return (await this.get(project.id)) ?? { ...project, name, key };
    }
  }

  private async createNow({ kind, name: given, key: chosen }: CreateProject): Promise<Project> {
    const name = checkProjectName(given);
    const projects = await this.list();
    const key =
      chosen ??
      suggestProjectKey(
        name,
        projects.map((project) => project.key),
      );
    if (key === '') {
      throw new ProjectKeyRequiredError();
    }
    checkProjectKey(key);
    checkFree(projects, null, name, key);
    const id = this.newId();
    const contentKeyId = await this.options.keys.create(id);
    const at = this.clock.now().getTime();
    const save = (itemKind: string, body: Uint8Array, itemId?: string) =>
      this.options.sync.save({ itemId, kind: itemKind, name: itemKind, body, contentKeyId });
    for (const [position, column] of NEW_PROJECT_COLUMNS[kind].entries()) {
      await save(BOARD_COLUMN_KIND, writeBoardColumnRecord({ project: id, name: column, position }, at));
    }
    await save(
      VIEW_KIND,
      writeViewRecord(
        {
          project: id,
          name: NEW_PROJECT_VIEW,
          type: 'Board',
          position: 0,
          filters: null,
          sorting: null,
          grouping: null,
          columns: null,
        },
        at,
      ),
    );
    if (kind === 'Issue') {
      await save(ISSUE_COUNTER_KIND, writeIssueCounterRecord({ project: id, nextNumber: 1 }, at));
    }
    // The project last: a project listed has its board.
    const record: ProjectRecord = { kind, name, key, contentKeyId, inbox: false, createdAt: at };
    await save(PROJECT_KIND, writeProjectRecord(record, at), id);
    return { id, ...record, openWorkItems: 0 };
  }

  /**
   * Saves the numbered names and keys the projects settle on (see `settled`), so every device and every command that
   * addresses a project by its key finds one project; answers how many it changed. A full device runs it after its
   * projects change on another device; an agent device changes no project (§7), and lists them settled meanwhile.
   */
  async settle(): Promise<number> {
    const held = await this.held();
    const names = settled(held);
    const unsettled = held.filter(({ item, record }) => {
      const now = names.get(item.itemId);
      return now !== undefined && (now.name !== record.name || now.key !== record.key);
    });
    if (unsettled.length === 0) {
      return 0;
    }
    try {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_RENAME_PROJECTS);
    } catch (error) {
      if (error instanceof AgentDeviceRefusedError) {
        return 0;
      }
      throw error;
    }
    let changed = 0;
    for (const { item, record } of unsettled) {
      const now = names.get(item.itemId);
      if (now === undefined) {
        continue;
      }
      const changes: Record<string, unknown> = {};
      if (now.name !== record.name) {
        changes.name = now.name;
      }
      if (now.key !== record.key) {
        changes.key = now.key;
      }
      try {
        await this.options.sync.save({
          itemId: item.itemId,
          kind: PROJECT_KIND,
          name: PROJECT_KIND,
          contentKeyId: item.contentKeyId,
          body: changeRecord(item.body, changes, this.clock.now().getTime()),
          expectedBody: item.body,
        });
        changed += 1;
      } catch (error) {
        // Changed meanwhile, on this device or by a sync: the next settling reads it as it is now.
        if (!(error instanceof ItemChangedError)) {
          throw error;
        }
      }
    }
    return changed;
  }
}
