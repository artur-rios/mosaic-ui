import { eq } from 'drizzle-orm';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { HistoryNothingToUndoError } from '../history/history-errors';
import { canonicalJson } from '../history/history-records';
import { NO_HISTORY, type HistoryRecorder } from '../history/item-history';
import { systemClock, type Clock } from '../platform/clock';
import type { RecordStore } from '../storage/record-store';
import { appSetting } from '../storage/schema';
import { ItemChangedError, type ItemChangeInput } from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import { randomUuid } from '../vault/content-keys';
import { AGENT_CANNOT_DELETE_VIEWS } from '../vault/project-content-keys';
import { ProjectNotFoundError } from './project-names';
import {
  changeRecord,
  readViewMadeAt,
  readViewRecord,
  VIEW_KIND,
  writeViewRecord,
  type ViewRecord,
} from './project-records';
import type { Project } from './projects';
import { isCalendarDate } from './task-fields';
import {
  arrangeView,
  checkColumns,
  checkFilters,
  checkGrouping,
  checkSorting,
  checkViewName,
  checkViewType,
  defaultTableColumns,
  MAX_VIEWS,
  MIN_VIEWS,
  readColumns,
  readFilters,
  readGrouping,
  readSorting,
  sameViewName,
  settleViews,
  ViewAmbiguousError,
  ViewLimitReachedError,
  ViewMinimumReachedError,
  ViewNameTakenError,
  ViewNotFoundError,
  ViewSettingInvalidError,
  type ArrangedView,
  type SettledViews,
  type TableField,
  type ViewField,
  type ViewFilters,
  type ViewGrouping,
  type ViewSettings,
  type ViewSorting,
} from './views';
import type { Task, TaskBoard, UndoMark } from './work-items';

// A project's views as records (UC-66, FR-VW-01 to FR-VW-09): listed, added, renamed, given another type, their
// filters, sorting, grouping and table fields set, deleted, and shown over the project's work items (views.ts). A full
// device or an agent device in its projects adds and changes them; only a full device deletes one (§7) or settles what
// several devices' changes merged into. Each device keeps the view each project was last shown in, never synced (FR-VW-08),
// and where each roadmap was left, its zoom and the first day it showed (UC-68 AF-02), never synced either.

/** A view of a project, under the name it settles on, with its settings as this version reads them. */
export interface ProjectView extends ViewSettings {
  id: string;
  projectId: string;
  name: string;
  position: number;
}

/** A view added (step 2). */
export interface AddView {
  name: string;
  /** Its type, or how it is written in any case (`list`). */
  type: string;
}

/** Changes to a view's settings (step 3): each one given is set, null clearing it; each absent one stays as it is. */
export interface EditView {
  filters?: ViewFilters;
  sorting?: ViewSorting | null;
  grouping?: ViewGrouping | null;
  /** A table's fields, in order; null for the default ones. */
  columns?: TableField[] | null;
}

/** A view deleted (step 4): it as it was, and when. */
export interface DeletedView {
  view: ProjectView;
  removedAt: number;
}

/** A view shown (step 3, AF-05): the project, the view, its work items as it shows them, and the board they are on. */
export interface ShownView {
  project: Project;
  view: ProjectView;
  arranged: ArrangedView<Task>;
  board: TaskBoard;
}

/** The view each project was last shown in on this device (FR-VW-08): its own setting, never synced. */
export interface LastViews {
  get(projectId: string): Promise<string | null>;
  set(projectId: string, viewId: string): Promise<void>;
}

/** The device setting naming the view the project `projectId` was last shown in. */
export function lastViewSettingKey(projectId: string): string {
  return `views.last-used.${projectId}`;
}

/** The views last used, kept in the device's settings (`app_setting`), as the writing mode is: never synced. */
export function recordStoreLastViews(store: () => Promise<RecordStore>): LastViews {
  return {
    async get(projectId) {
      const { db } = await store();
      const rows = await db
        .select({ value: appSetting.value })
        .from(appSetting)
        .where(eq(appSetting.key, lastViewSettingKey(projectId)))
        .limit(1);
      return rows[0]?.value ?? null;
    },
    async set(projectId, viewId) {
      const { db } = await store();
      await db
        .insert(appSetting)
        .values({ key: lastViewSettingKey(projectId), value: viewId })
        .onConflictDoUpdate({ target: appSetting.key, set: { value: viewId } });
    },
  };
}

/** A roadmap's zooms (UC-68 AF-02): its timeline in weeks, months or quarters. */
export const ROADMAP_ZOOMS = ['weeks', 'months', 'quarters'] as const;

export type RoadmapZoom = (typeof ROADMAP_ZOOMS)[number];

/** Where a roadmap was left on a device (UC-68 AF-02): its zoom, and the first day its timeline showed, YYYY-MM-DD. */
export interface RoadmapPlace {
  zoom: RoadmapZoom;
  from: string;
}

/** The roadmaps' places a device keeps, by view: as it keeps them, written; null for none. */
export interface RoadmapPlaces {
  get(viewId: string): Promise<string | null>;
  set(viewId: string, value: string): Promise<void>;
}

/** The device setting holding where the roadmap `viewId` was left. */
export function roadmapPlaceSettingKey(viewId: string): string {
  return `views.roadmap-place.${viewId}`;
}

/** The place `value` holds, written by `writeRoadmapPlace`; null for none, or one this version cannot read. */
export function readRoadmapPlace(value: string | null): RoadmapPlace | null {
  if (value === null) {
    return null;
  }
  let read: unknown;
  try {
    read = JSON.parse(value);
  } catch {
    return null;
  }
  if (typeof read !== 'object' || read === null || Array.isArray(read)) {
    return null;
  }
  const { zoom, from } = read as Record<string, unknown>;
  return ROADMAP_ZOOMS.includes(zoom as RoadmapZoom) && typeof from === 'string' && isCalendarDate(from)
    ? { zoom: zoom as RoadmapZoom, from }
    : null;
}

/** The roadmaps' places kept in the device's settings (`app_setting`), as the view last used is: never synced. */
export function recordStoreRoadmapPlaces(store: () => Promise<RecordStore>): RoadmapPlaces {
  return {
    async get(viewId) {
      const { db } = await store();
      const rows = await db
        .select({ value: appSetting.value })
        .from(appSetting)
        .where(eq(appSetting.key, roadmapPlaceSettingKey(viewId)))
        .limit(1);
      return rows[0]?.value ?? null;
    },
    async set(viewId, value) {
      const { db } = await store();
      await db
        .insert(appSetting)
        .values({ key: roadmapPlaceSettingKey(viewId), value })
        .onConflictDoUpdate({ target: appSetting.key, set: { value } });
    },
  };
}

/** No roadmap's place kept: each opens where the app first puts it. */
export const NO_ROADMAP_PLACES: RoadmapPlaces = {
  get: () => Promise.resolve(null),
  set: () => Promise.resolve(),
};

/** No view remembered: every project opens on its first view. */
export const NO_LAST_VIEWS: LastViews = {
  get: () => Promise.resolve(null),
  set: () => Promise.resolve(),
};

export interface ProjectViewsOptions {
  items: () => Promise<{ ofKind(kind: string): Promise<LocalItem[]> }>;
  /** What saves the views' records: the SyncEngine. */
  sync: { save(change: ItemChangeInput): Promise<LocalItem> };
  /** Refuses an agent device what it may not do (§7): ProjectContentKeys. */
  keys: { requireFullDevice(refusal: string): Promise<void> };
  /** The vault's projects, which hold the views. */
  projects: () => { get(keyOrId: string): Promise<Project | null> };
  /** The projects' work items on their boards, which every view shows (FR-TK-09): WorkItems. */
  workItems?: () => { taskBoard(keyOrId: string): Promise<TaskBoard | null> };
  /** The view each project was last shown in here; none remembered when absent. */
  lastViews?: LastViews;
  /** Where each roadmap was left here (UC-68 AF-02); none kept when absent. */
  roadmapPlaces?: RoadmapPlaces;
  /** What records every change made here as an entry of the view's history (FR-HI-01). */
  history?: HistoryRecorder;
  clock?: Clock;
  newId?: () => string;
}

/** A view's record as this device holds it, out of the Trash. */
interface Held {
  item: LocalItem;
  record: ViewRecord;
  madeAt: number;
}

/** A project's views as held: each record, by id, and what they settle on. */
interface HeldViews {
  records: Map<string, Held>;
  settled: SettledViews;
}

/** How many times a change is made again when a sync changed the record meanwhile. */
const CHANGE_TRIES = 3;

/** The values a view's settings are written with: none set is null. */
/** A setting `read` as this version reads it: ViewSettingInvalidError for one it cannot (an undo's value, UC-69). */
function readSetting<T>(value: unknown, read: (value: unknown) => T | null, field: ViewField): T {
  const setting = read(value);
  if (setting === null) {
    throw new ViewSettingInvalidError('This setting is not one this version knows.', field);
  }
  return setting;
}

function written(settings: ViewSettings): Record<string, unknown> {
  return {
    filters: Object.keys(settings.filters).length === 0 ? null : settings.filters,
    sorting: settings.sorting,
    grouping: settings.grouping,
    columns: settings.columns,
  };
}

/**
 * The vault's projects' views (UC-66): each a record of its project, encrypted with the project's content key (FR-VK-15,
 * FR-VW-09), every change made here an entry of its history (FR-HI-01): its creation, each rename, change of type or of
 * settings, and its deletion.
 */
export class ProjectViews {
  private readonly clock: Clock;
  private readonly newId: () => string;
  private readonly history: HistoryRecorder;
  private readonly lastViews: LastViews;
  private readonly roadmapPlaces: RoadmapPlaces;
  private changing: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: ProjectViewsOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
    this.history = options.history ?? NO_HISTORY;
    this.lastViews = options.lastViews ?? NO_LAST_VIEWS;
    this.roadmapPlaces = options.roadmapPlaces ?? NO_ROADMAP_PLACES;
  }

  /** The views of the project with the key or identifier `keyOrId`, first to last; ProjectNotFoundError without it. */
  async list(keyOrId: string): Promise<ProjectView[]> {
    const project = await this.project(keyOrId);
    return this.shown((await this.byProject()).get(project.id));
  }

  /** The view `id` while it is one of a project's, under the name it settles on; null otherwise. */
  async get(id: string): Promise<ProjectView | null> {
    for (const views of (await this.byProject()).values()) {
      if (views.records.has(id)) {
        return this.shown(views).find((view) => view.id === id) ?? null;
      }
    }
    return null;
  }

  /**
   * The view of the project `keyOrId` that `given` names (the CLI's `<view>`): its name, ignoring case, or its id or the
   * start of it, in any case. ViewNotFoundError when none has it; ViewAmbiguousError when more than one id starts with it.
   */
  async find(keyOrId: string, given: string): Promise<ProjectView> {
    const views = await this.list(keyOrId);
    const wanted = given.trim();
    const byName = views.find((view) => sameViewName(view.name, wanted));
    if (byName !== undefined) {
      return byName;
    }
    const start = wanted.toLowerCase();
    const byId = start === '' ? [] : views.filter((view) => view.id.toLowerCase().startsWith(start));
    const exact = byId.find((view) => view.id.toLowerCase() === start);
    if (exact !== undefined) {
      return exact;
    }
    if (byId.length > 1) {
      throw new ViewAmbiguousError(wanted, byId.length);
    }
    const [found] = byId;
    if (found === undefined) {
      throw new ViewNotFoundError();
    }
    return found;
  }

  /**
   * The view the project `keyOrId` opens on (step 1, FR-VW-08): the one last used on this device, or its first view when
   * that one is gone or none was; null for a project with no view at all. ProjectNotFoundError without the project.
   */
  async opening(keyOrId: string): Promise<ProjectView | null> {
    const project = await this.project(keyOrId);
    const views = await this.list(project.id);
    const last = await this.lastViews.get(project.id);
    return views.find((view) => view.id === last) ?? views[0] ?? null;
  }

  /** Remembers on this device that the view `id` was shown last in its project (FR-VW-08); ViewNotFoundError without it. */
  async use(id: string): Promise<ProjectView> {
    const view = await this.get(id);
    if (view === null) {
      throw new ViewNotFoundError();
    }
    await this.lastViews.set(view.projectId, view.id);
    return view;
  }

  /** Where the roadmap `id` was left on this device (UC-68 AF-02): its zoom and first day; null when it was not. */
  async roadmapPlace(id: string): Promise<RoadmapPlace | null> {
    return readRoadmapPlace(await this.roadmapPlaces.get(id));
  }

  /**
   * Keeps on this device where the roadmap `id` was left (UC-68 AF-02), never synced: ViewNotFoundError without the view;
   * ViewSettingInvalidError for a zoom there is not, or a first day that is no day of the calendar.
   */
  async keepRoadmapPlace(id: string, place: RoadmapPlace): Promise<void> {
    if (!ROADMAP_ZOOMS.includes(place.zoom)) {
      throw new ViewSettingInvalidError("A roadmap's zoom is weeks, months or quarters.", 'type');
    }
    if (!isCalendarDate(place.from)) {
      throw new ViewSettingInvalidError('A day is written YYYY-MM-DD.', 'type');
    }
    if ((await this.get(id)) === null) {
      throw new ViewNotFoundError();
    }
    await this.roadmapPlaces.set(id, JSON.stringify({ zoom: place.zoom, from: place.from }));
  }

  /**
   * The work items of the project `keyOrId` as its view `given` shows them (step 3, AF-05; `find`), or as the view it
   * opens on does when `given` is absent. ProjectNotFoundError without the project; ViewNotFoundError without the view.
   */
  async show(keyOrId: string, given?: string): Promise<ShownView> {
    const project = await this.project(keyOrId);
    const view = given === undefined ? await this.opening(project.id) : await this.find(project.id, given);
    const board = await this.options.workItems?.().taskBoard(project.id);
    if (view === null || board === null || board === undefined) {
      throw new ViewNotFoundError();
    }
    return { project, view, board, arranged: arrangeView(view, board, project.kind) };
  }

  /**
   * Adds a view named `name` of `type` to the project `keyOrId` (step 2, FR-VW-03), after its other views, with no
   * filter, sorting or grouping, a table with its project kind's default fields, the first entry of its history recorded.
   * Refused saying why: at 20 views or more (AF-01: ViewLimitReachedError), and a name empty, longer than 50 characters
   * or another view's of the project, ignoring case (AF-03). An agent device adds views to its projects (§7).
   */
  add(keyOrId: string, { name, type }: AddView): Promise<ProjectView> {
    return this.oneAtATime(async () => {
      const kept = checkViewName(name);
      const viewType = checkViewType(type);
      const project = await this.project(keyOrId);
      const views = this.shown((await this.byProject()).get(project.id));
      if (views.length >= MAX_VIEWS) {
        throw new ViewLimitReachedError();
      }
      if (views.some((view) => sameViewName(view.name, kept))) {
        throw new ViewNameTakenError();
      }
      const at = this.clock.now().getTime();
      const saved = await this.options.sync.save({
        itemId: this.newId(),
        kind: VIEW_KIND,
        name: VIEW_KIND,
        contentKeyId: project.contentKeyId,
        body: writeViewRecord(
          {
            project: project.id,
            name: kept,
            type: viewType,
            position: Math.max(-1, ...views.map((view) => view.position)) + 1,
            filters: null,
            sorting: null,
            grouping: null,
            columns: viewType === 'Table' ? defaultTableColumns(project.kind) : null,
          },
          at,
        ),
      });
      await this.history.record({
        itemId: saved.itemId,
        contentKeyId: saved.contentKeyId,
        before: null,
        after: saved.body,
      });
      return this.one(saved.itemId);
    });
  }

  /**
   * Renames the view `id` (step 4, FR-VW-04): the name checked as a new one's (AF-03), its own free to it; its settings
   * stay. ViewNotFoundError without it.
   */
  rename(id: string, name: string): Promise<ProjectView> {
    return this.change(id, (held, views) => {
      const kept = checkViewName(name);
      if (views.some((view) => view.id !== id && sameViewName(view.name, kept))) {
        throw new ViewNameTakenError();
      }
      return kept === held.record.name ? {} : { name: kept };
    });
  }

  /**
   * Gives the view `id` another type (step 4, FR-VW-04), keeping its filters, sorting and grouping; one becoming a table
   * without fields of its own takes its project kind's default ones. ViewNotFoundError without it.
   */
  setType(id: string, type: string): Promise<ProjectView> {
    return this.change(id, (held, _views, project) => {
      const viewType = checkViewType(type);
      if (viewType === held.record.type) {
        return {};
      }
      const columns =
        viewType === 'Table' && readColumns(held.record.columns) === null
          ? { columns: defaultTableColumns(project.kind) }
          : {};
      return { type: viewType, ...columns };
    });
  }

  /**
   * Sets the filters, sorting, grouping or table fields of the view `id` that `changes` gives (step 3, FR-VW-05), each
   * checked (ViewSettingInvalidError saying why); only those whose value changes are written, at this device's time, so
   * another device's change to another field survives the merge (FR-SY-06). ViewNotFoundError without it.
   */
  edit(id: string, changes: EditView): Promise<ProjectView> {
    return this.change(id, (held) => {
      const now = this.settingsOf(held.record);
      const next: ViewSettings = {
        ...now,
        ...(changes.filters === undefined ? {} : { filters: checkFilters(changes.filters) }),
        ...(changes.sorting === undefined
          ? {}
          : { sorting: changes.sorting === null ? null : checkSorting(changes.sorting) }),
        ...(changes.grouping === undefined
          ? {}
          : { grouping: changes.grouping === null ? null : checkGrouping(changes.grouping) }),
        ...(changes.columns === undefined
          ? {}
          : { columns: changes.columns === null ? null : checkColumns(changes.columns) }),
      };
      const before = written(now);
      const after = written(next);
      return Object.fromEntries(
        Object.entries(after).filter(([field, value]) => canonicalJson(value) !== canonicalJson(before[field])),
      );
    });
  }

  /**
   * Deletes the view `id` (step 4, FR-VW-03): its record says when, and stays, so a project another device left with no
   * view offline gets this one back (views.ts); its history entry recorded. AgentDeviceRefusedError on an agent device,
   * naming the rule (AF-04, §7, FR-CL-12); ViewMinimumReachedError when it is the project's only view (AF-02);
   * ViewNotFoundError without it.
   */
  delete(id: string, { undoes }: UndoMark = {}): Promise<DeletedView> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_DELETE_VIEWS);
      const view = await this.get(id);
      if (view === null) {
        throw new ViewNotFoundError();
      }
      const removedAt = this.clock.now().getTime();
      await this.changeNow(
        id,
        (_held, views) => {
          if (views.length <= MIN_VIEWS) {
            throw new ViewMinimumReachedError();
          }
          return { removedAt };
        },
        undoes,
      );
      return { view, removedAt };
    });
  }

  /**
   * Undoes a change of the view `id` (UC-69 steps 2 and 3, FR-HI-04): gives back to each field in `values` the value it
   * had before the entry `undoes`, as renaming it, changing its type and its settings do, each checked as there (a name
   * another view has now: ViewNameTakenError; a setting this version refuses: ViewSettingInvalidError), recorded as a
   * new entry naming that one. A deleted view comes back while its project has fewer than 20 (ViewLimitReachedError) and
   * no other view has its name; one brought back is deleted again as `delete` deletes it, a full device's only, leaving
   * the project one view at least (ViewMinimumReachedError). HistoryNothingToUndoError when it is as it was already;
   * ViewNotFoundError without it.
   */
  undoChanges(id: string, values: Readonly<Record<string, unknown>>, undoes: string): Promise<ProjectView | null> {
    return this.oneAtATime(async () => {
      if (typeof values.removedAt === 'number') {
        await this.options.keys.requireFullDevice(AGENT_CANNOT_DELETE_VIEWS);
      }
      for (let tries = 1; ; tries++) {
        const projectViews = [...(await this.byProject()).values()].find((views) => views.records.has(id));
        const held = projectViews?.records.get(id);
        if (projectViews === undefined || held === undefined) {
          throw new ViewNotFoundError();
        }
        const views = this.shown(projectViews);
        const others = views.filter((view) => view.id !== id);
        const removed = held.record.removedAt != null;
        const restoring: Record<string, unknown> = {};
        if ('removedAt' in values) {
          const at = values.removedAt;
          if (at === null && removed) {
            if (others.length >= MAX_VIEWS) {
              throw new ViewLimitReachedError();
            }
            restoring.removedAt = null;
          } else if (typeof at === 'number' && !removed) {
            if (views.length <= MIN_VIEWS) {
              throw new ViewMinimumReachedError();
            }
            restoring.removedAt = at;
          }
        } else if (removed) {
          throw new ViewNotFoundError();
        }
        const name = 'name' in values ? checkViewName(typeof values.name === 'string' ? values.name : '') : null;
        if (name !== null) {
          restoring.name = name;
        }
        // Its name is checked when it is given back, or when the view comes back: no other view of the project has it.
        const named = name !== null || restoring.removedAt === null;
        if (named && others.some((view) => sameViewName(view.name, name ?? held.record.name))) {
          throw new ViewNameTakenError();
        }
        if ('type' in values) {
          restoring.type = checkViewType(typeof values.type === 'string' ? values.type : '');
        }
        const settings = this.settingsOf(held.record);
        const next: ViewSettings = {
          ...settings,
          ...('filters' in values ? { filters: checkFilters(readFilters(values.filters)) } : {}),
          ...('sorting' in values
            ? {
                sorting:
                  values.sorting === null ? null : checkSorting(readSetting(values.sorting, readSorting, 'sorting')),
              }
            : {}),
          ...('grouping' in values
            ? {
                grouping:
                  values.grouping === null
                    ? null
                    : checkGrouping(readSetting(values.grouping, readGrouping, 'grouping')),
              }
            : {}),
          ...('columns' in values
            ? {
                columns:
                  values.columns === null ? null : checkColumns(readSetting(values.columns, readColumns, 'columns')),
              }
            : {}),
        };
        const after = written(next);
        for (const field of ['filters', 'sorting', 'grouping', 'columns'] as const) {
          if (field in values) {
            restoring[field] = after[field];
          }
        }
        const now: Record<string, unknown> = { ...held.record, removedAt: held.record.removedAt ?? null };
        const changes = Object.fromEntries(
          Object.entries(restoring).filter(
            ([field, value]) => canonicalJson(now[field] ?? null) !== canonicalJson(value),
          ),
        );
        if (Object.keys(changes).length === 0) {
          throw new HistoryNothingToUndoError();
        }
        try {
          const saved = await this.options.sync.save({
            itemId: id,
            kind: VIEW_KIND,
            name: VIEW_KIND,
            contentKeyId: held.item.contentKeyId,
            body: changeRecord(held.item.body, changes, this.clock.now().getTime()),
            expectedBody: held.item.body,
          });
          await this.history.record({
            itemId: id,
            contentKeyId: saved.contentKeyId,
            before: held.item.body,
            after: saved.body,
            undoes,
          });
        } catch (error) {
          if (error instanceof ItemChangedError && tries < CHANGE_TRIES) {
            continue;
          }
          throw error;
        }
        return this.get(id);
      }
    });
  }

  /**
   * Saves what the projects' views settle on (views.ts), so every device and every command finds one view by each name:
   * the deleted view that comes back to a project left with none, and the numbered names of views sharing one. A full
   * device runs it after a sync brings other devices' changes, with the projects' settling; an agent device changes
   * nothing (§7) and shows them settled meanwhile. No history entry: nobody made the change. How many records changed.
   */
  settle(): Promise<number> {
    return this.oneAtATime(async () => {
      const unsettled = [...(await this.byProject()).values()].filter(
        ({ settled }) => settled.restored.length > 0 || settled.renamed.size > 0,
      );
      if (unsettled.length === 0 || !(await this.onFullDevice())) {
        return 0;
      }
      let changed = 0;
      for (const { records, settled } of unsettled) {
        for (const [id, { item }] of records) {
          const changes: Record<string, unknown> = {};
          if (settled.restored.includes(id)) {
            changes.removedAt = null;
          }
          const name = settled.renamed.get(id);
          if (name !== undefined) {
            changes.name = name;
          }
          if (Object.keys(changes).length > 0) {
            changed += await this.saveSettled(item, changes);
          }
        }
      }
      return changed;
    });
  }

  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.changing.then(work, work);
    this.changing = next.catch(() => undefined);
    return next;
  }

  private async project(keyOrId: string): Promise<Project> {
    const project = await this.options.projects().get(keyOrId);
    if (project === null) {
      throw new ProjectNotFoundError();
    }
    return project;
  }

  /** Every project's view records out of the Trash this version reads, by project id, and what each project's settle on. */
  private async byProject(): Promise<Map<string, HeldViews>> {
    const records = new Map<string, Map<string, Held>>();
    for (const item of await (await this.options.items()).ofKind(VIEW_KIND)) {
      const record = item.trashedAt === null && item.deleting !== true ? readViewRecord(item.body) : null;
      const madeAt = readViewMadeAt(item.body);
      if (record === null || madeAt === null) {
        continue;
      }
      const held = records.get(record.project) ?? new Map<string, Held>();
      held.set(item.itemId, { item, record, madeAt });
      records.set(record.project, held);
    }
    return new Map(
      [...records].map(([projectId, held]) => [
        projectId,
        {
          records: held,
          settled: settleViews(
            [...held].map(([id, { record, madeAt }]) => ({
              id,
              name: record.name,
              position: record.position,
              removedAt: record.removedAt ?? null,
              madeAt,
            })),
          ),
        },
      ]),
    );
  }

  /** A view record's settings, as this version reads them. */
  private settingsOf(record: ViewRecord): ViewSettings {
    return {
      type: record.type,
      filters: readFilters(record.filters),
      sorting: readSorting(record.sorting),
      grouping: readGrouping(record.grouping),
      columns: readColumns(record.columns),
    };
  }

  /** The views of `views`, one project's, first to last, as they settle. */
  private shown(views: HeldViews | undefined): ProjectView[] {
    if (views === undefined) {
      return [];
    }
    return views.settled.views.flatMap(({ id, name, position }) => {
      const held = views.records.get(id);
      return held === undefined
        ? []
        : [{ id, projectId: held.record.project, name, position, ...this.settingsOf(held.record) }];
    });
  }

  private async one(id: string): Promise<ProjectView> {
    const view = await this.get(id);
    if (view === null) {
      throw new ViewNotFoundError();
    }
    return view;
  }

  /** Makes `compute`'s changes to the view `id`, one change at a time. */
  private change(
    id: string,
    compute: (held: Held, views: ProjectView[], project: Project) => Record<string, unknown>,
  ): Promise<ProjectView> {
    return this.oneAtATime(() => this.changeNow(id, compute));
  }

  /**
   * Saves the changes `compute` makes from the view `id` as it is now, among its project's views, then records them in
   * its history; nothing changed saves nothing. Made again over the view as a sync left it, when one changed it meanwhile.
   */
  private async changeNow(
    id: string,
    compute: (held: Held, views: ProjectView[], project: Project) => Record<string, unknown>,
    undoes?: string,
  ): Promise<ProjectView> {
    for (let tries = 1; ; tries++) {
      const view = await this.get(id);
      const views = view === null ? undefined : (await this.byProject()).get(view.projectId);
      const held = views?.records.get(id);
      const project = view === null ? null : await this.options.projects().get(view.projectId);
      if (view === null || held === undefined || views === undefined || project === null) {
        throw new ViewNotFoundError();
      }
      const changes = compute(held, this.shown(views), project);
      if (Object.keys(changes).length === 0) {
        return view;
      }
      try {
        const saved = await this.options.sync.save({
          itemId: id,
          kind: VIEW_KIND,
          name: VIEW_KIND,
          contentKeyId: held.item.contentKeyId,
          body: changeRecord(held.item.body, changes, this.clock.now().getTime()),
          expectedBody: held.item.body,
        });
        await this.history.record({
          itemId: id,
          contentKeyId: saved.contentKeyId,
          before: held.item.body,
          after: saved.body,
          ...(undoes === undefined ? {} : { undoes }),
        });
      } catch (error) {
        // Changed by a sync since it was read: checked and made again over the view as it is now.
        if (error instanceof ItemChangedError && tries < CHANGE_TRIES) {
          continue;
        }
        throw error;
      }
      return (await this.get(id)) ?? view;
    }
  }

  /** Whether this is a full device, which alone settles views (§7). */
  private async onFullDevice(): Promise<boolean> {
    try {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_DELETE_VIEWS);
      return true;
    } catch (error) {
      if (error instanceof AgentDeviceRefusedError) {
        return false;
      }
      throw error;
    }
  }

  /** Saves `changes` to `item` as it was read: 1, or 0 when it changed meanwhile and the next settling reads it. */
  private async saveSettled(item: LocalItem, changes: Record<string, unknown>): Promise<number> {
    try {
      await this.options.sync.save({
        itemId: item.itemId,
        kind: VIEW_KIND,
        name: VIEW_KIND,
        contentKeyId: item.contentKeyId,
        body: changeRecord(item.body, changes, this.clock.now().getTime()),
        expectedBody: item.body,
      });
      return 1;
    } catch (error) {
      if (!(error instanceof ItemChangedError)) {
        throw error;
      }
      return 0;
    }
  }
}
