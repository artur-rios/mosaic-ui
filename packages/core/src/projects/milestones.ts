import { AgentDeviceRefusedError } from '../accounts/errors';
import { MosaicError } from '../errors';
import { AmbiguousIdError, matchingIds, type IdMatch } from '../id-prefix';
import { HistoryNothingToUndoError, HistoryProjectGoneError } from '../history/history-errors';
import { canonicalJson } from '../history/history-records';
import { NO_HISTORY, type HistoryRecorder } from '../history/item-history';
import type { DeletedPermanently } from '../notes/notes';
import { systemClock, type Clock } from '../platform/clock';
import { ItemChangedError, type ItemChangeInput, type PermanentDeletion } from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import {
  TrashEntryInProjectError,
  TrashEntryNotFoundError,
  TrashProjectNotNeededError,
  type TrashEntry,
} from '../trash/trash';
import { randomUuid } from '../vault/content-keys';
import {
  AGENT_CANNOT_DELETE_MILESTONES,
  AGENT_CANNOT_USE_TRASH,
  AGENT_TASKS_IN_ITS_PROJECTS,
} from '../vault/project-content-keys';
import {
  MAX_MILESTONE_TITLE_LENGTH,
  readMilestoneRecord,
  writeMilestoneRecord,
  type MilestoneRecord,
} from './milestone-records';
import type { HeldWorkItems, ProjectWorkItems, WorkItemsTarget } from './project-deletion';
import { numberedProjectName, ProjectNotFoundError } from './project-names';
import {
  changeRecord,
  deletedWithProject,
  DELETION_MARK,
  MILESTONE_KIND,
  readProjectRecord,
  WORK_ITEM_KIND,
} from './project-records';
import type { Project } from './projects';
import {
  isCalendarDate,
  IssueProjectInTrashError,
  IssueProjectNeededError,
  NoIssueProjectError,
  TaskFieldError,
} from './task-fields';
import { readWorkItemRecord } from './work-item-records';
import type { Task, UndoMark } from './work-items';

// A project's milestones (UC-65, FR-IS-07 to FR-IS-11, BR-54): each a record of its issue project (milestone-records.ts),
// listed with its state, due date and progress; created, edited, closed and reopened by a full device or by an agent
// device in its projects, and deleted to the Trash by a full device only, which clears it from its issues. An issue names
// its milestone (work-item-records.ts); WorkItems asks here which milestone a given title or id is, and what each is.

/** The fields of a milestone a refusal can be about. */
export type MilestoneField = 'title' | 'description' | 'dueDate' | 'project';

/** A milestone's field was refused: `field` says which, so the app says it under that field. */
export class MilestoneFieldError extends MosaicError {
  constructor(
    code: string,
    message: string,
    readonly field: MilestoneField,
  ) {
    super(code, message);
  }
}

/** AF-01: the title is empty. */
export class MilestoneTitleRequiredError extends MilestoneFieldError {
  constructor() {
    super('milestone-title-required', 'A milestone needs a title.', 'title');
  }
}

/** AF-01: the title is longer than 200 characters. */
export class MilestoneTitleTooLongError extends MilestoneFieldError {
  constructor() {
    super(
      'milestone-title-too-long',
      `A milestone's title has at most ${String(MAX_MILESTONE_TITLE_LENGTH)} characters: put the rest in its description.`,
      'title',
    );
  }
}

/** AF-01: another milestone of the project has the title, ignoring case. */
export class MilestoneTitleTakenError extends MilestoneFieldError {
  constructor() {
    super(
      'milestone-title-taken',
      'Another milestone of this project already has this title (titles are compared ignoring case).',
      'title',
    );
  }
}

/** The due date is not a day of the calendar written YYYY-MM-DD. */
export class MilestoneDateInvalidError extends MilestoneFieldError {
  constructor() {
    super('milestone-date-invalid', 'A date is a day of the calendar, written YYYY-MM-DD.', 'dueDate');
  }
}

/** Milestones are an issue project's (FR-IS-07): the project given is a normal project. */
export class MilestoneProjectNotIssueError extends MilestoneFieldError {
  constructor() {
    super(
      'milestone-project-not-issue',
      'A normal project has no milestones: milestones belong to issue projects.',
      'project',
    );
  }
}

/** No milestone this device holds out of the Trash has the title or id given. */
export class MilestoneNotFoundError extends TaskFieldError {
  constructor() {
    super(
      'milestone-not-found',
      'There is no such milestone in this project: it was deleted, or no milestone has that title or id.',
      'milestone',
    );
  }
}

/** The start of an id given is the start of more than one milestone's. */
export class MilestoneAmbiguousError extends AmbiguousIdError {
  constructor(given: string, matches: readonly IdMatch[]) {
    super(
      'milestone-ambiguous',
      `${String(matches.length)} milestones have an id starting with “${given}”: give more of it.`,
      matches,
    );
  }
}

/** UC-62 AF-02, FR-IS-08: an issue takes only one of its own project's milestones. */
export class MilestoneOfAnotherProjectError extends TaskFieldError {
  constructor() {
    super(
      'milestone-other-project',
      "That milestone belongs to another project: an issue takes one of its own project's milestones.",
      'milestone',
    );
  }
}

/** A closed milestone is not offered to an issue (FR-IS-08): only one already set stays. */
export class MilestoneClosedError extends TaskFieldError {
  constructor() {
    super('milestone-closed', 'That milestone is closed: reopen it to add issues to it.', 'milestone');
  }
}

/** Only an issue has a milestone (§4.11 WorkItem.MilestoneId). */
export class TaskMilestoneNotIssueError extends TaskFieldError {
  constructor() {
    super(
      'task-milestone-not-issue',
      'Only an issue has a milestone: a task of a normal project has none.',
      'milestone',
    );
  }
}

/** How far a milestone is (FR-IS-10): its closed issues over all of its issues out of the Trash; none for 0 (AF-04). */
export interface MilestoneProgress {
  closed: number;
  total: number;
}

/** A milestone as its project's list shows it (§4.12, FR-IS-10). */
export interface Milestone {
  id: string;
  projectId: string;
  /** Its title, numbered when an older milestone of its project has it (FR-PJ-13's way). */
  title: string;
  /** Markdown, or null. */
  description: string | null;
  /** YYYY-MM-DD, or null. */
  dueDate: string | null;
  closed: boolean;
  /** When it was closed; null while open. */
  closedAt: number | null;
  createdAt: number;
  progress: MilestoneProgress;
}

/** An issue's milestone, as the issue shows it. */
export interface TaskMilestone {
  id: string;
  title: string;
  closed: boolean;
}

/** A milestone of a project, as the issues name it: what WorkItems shows of an issue's milestone. */
export interface MilestoneRef extends TaskMilestone {
  projectId: string;
}

export interface CreateMilestone {
  title: string;
  /** Markdown; null or blank for none. */
  description?: string | null;
  /** YYYY-MM-DD; null for none. */
  dueDate?: string | null;
}

/** Changes to a milestone (step 2): each field given is set, null clearing it, and each absent one stays as it is. */
export interface EditMilestone {
  title?: string;
  description?: string | null;
  dueDate?: string | null;
}

/** A milestone deleted to the Trash (AF-02): it as it was, when, and how many issues it was cleared from. */
export interface DeletedMilestone {
  milestone: Milestone;
  trashedAt: Date;
  issues: number;
}

/** A milestone restored from the Trash (UC-51 for a milestone). */
export interface RestoredMilestone {
  milestone: Milestone;
  /** The issue project it is in now: its own, or the one picked when its own is gone for good (AF-05). */
  project: Project;
  /** Its title when it was deleted; `milestone.title` is numbered when another milestone of the project took it since. */
  from: string;
  /** Whether it went into the issue project picked, its own gone for good (AF-05). */
  moved: boolean;
  trashedAt: Date;
}

/**
 * An open milestone due today or overdue on the dashboard (FR-TD-02, UC-38 step 2): its project, whether it is overdue,
 * its due date before the day asked, and its open issues out of the Trash that are not due by their own date, those
 * being on the dashboard's due list already (UC-39's way).
 */
export interface DueMilestone {
  milestone: Milestone;
  project: Project;
  overdue: boolean;
  issues: Task[];
}

/** What the milestones need of the projects: listing them (Projects). */
export interface MilestoneProjects {
  list(): Promise<Project[]>;
  get(keyOrId: string): Promise<Project | null>;
}

export interface MilestonesOptions {
  items: () => Promise<{ ofKind(kind: string): Promise<LocalItem[]>; get(itemId: string): Promise<LocalItem | null> }>;
  /** What saves, trashes and deletes permanently the milestones, and clears them from their issues: the SyncEngine. */
  sync: {
    save(change: ItemChangeInput): Promise<LocalItem>;
    setTrashed(itemId: string, trashedAt: Date | null): Promise<LocalItem | null>;
    deletePermanently(itemId: string): Promise<PermanentDeletion | null>;
  };
  /** Refuses an agent device what it may not do (§7): ProjectContentKeys. */
  keys: { requireFullDevice(refusal: string): Promise<void> };
  /** The vault's projects, which hold the milestones. */
  projects: () => MilestoneProjects;
  /** The work items, whose open issues the dashboard lists under their milestone (`dueBy`): WorkItems. */
  workItems?: () => { tasks(keyOrId?: string): Promise<Task[]> };
  /** What records every change made here as an entry of the milestone's or the issue's history (FR-HI-01). */
  history?: HistoryRecorder;
  clock?: Clock;
  newId?: () => string;
}

/** A milestone's record as this device holds it, out of the Trash. */
interface Held {
  item: LocalItem;
  record: MilestoneRecord;
}

/** How many times a change is made again when a sync changed the record meanwhile. */
const CHANGE_TRIES = 3;

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A title as titles are compared (FR-IS-07): composed, in lower case. */
function foldTitle(title: string): string {
  return title.normalize('NFC').toLowerCase();
}

/** The title kept: composed, trimmed, 1 to 200 characters (AF-01). */
function checkedTitle(title: string): string {
  const kept = title.normalize('NFC').trim();
  if (kept === '') {
    throw new MilestoneTitleRequiredError();
  }
  if (Array.from(kept).length > MAX_MILESTONE_TITLE_LENGTH) {
    throw new MilestoneTitleTooLongError();
  }
  return kept;
}

/** The description kept: null for none or only blanks. */
function checkedDescription(description: string | null | undefined): string | null {
  return description === undefined || description === null || description.trim() === '' ? null : description;
}

/** The due date kept: null for none; MilestoneDateInvalidError for one not written YYYY-MM-DD. */
function checkedDueDate(dueDate: string | null | undefined): string | null {
  const kept = dueDate?.trim() ?? '';
  if (kept === '') {
    return null;
  }
  if (!isCalendarDate(kept)) {
    throw new MilestoneDateInvalidError();
  }
  return kept;
}

/**
 * `title` numbered `n`, as a project's numbered name is (`Release` → `Release 2`, numberedProjectName), its end
 * shortened so it stays within 200 characters.
 */
export function numberedMilestoneTitle(title: string, n: number): string {
  const room = MAX_MILESTONE_TITLE_LENGTH - String(n).length - 1;
  const characters = Array.from(title);
  return numberedProjectName(characters.length > room ? characters.slice(0, room).join('').trimEnd() : title, n);
}

/** `wanted`, or the first numbered title that `taken` (folded titles) does not hold. */
function freeTitle(wanted: string, taken: ReadonlySet<string>): string {
  if (!taken.has(foldTitle(wanted))) {
    return wanted;
  }
  for (let n = 2; ; n++) {
    const candidate = numberedMilestoneTitle(wanted, n);
    if (!taken.has(foldTitle(candidate))) {
      return candidate;
    }
  }
}

/** Which of two milestones keeps a title both have (FR-PJ-13's way): the one created first, then the lower id. */
function bySeniority(a: Held, b: Held): number {
  return a.record.createdAt - b.record.createdAt || byText(a.item.itemId, b.item.itemId);
}

/**
 * The titles the milestones `held` settle on, by id (AF-01, FR-PJ-13's way): each keeps its own, but one whose title an
 * older milestone of its project has, ignoring case, which takes the next numbered one no milestone of the project has.
 * Two devices offline can each create a milestone of one title; once both sync, every device shows the same titles.
 */
export function settledMilestoneTitles(
  held: readonly { item: LocalItem; record: MilestoneRecord }[],
): Map<string, string> {
  const used = new Map<string, Set<string>>();
  for (const { record } of held) {
    const titles = used.get(record.project) ?? new Set<string>();
    titles.add(foldTitle(record.title));
    used.set(record.project, titles);
  }
  const kept = new Map<string, Set<string>>();
  const result = new Map<string, string>();
  for (const { item, record } of [...held].sort(bySeniority)) {
    const project = kept.get(record.project) ?? new Set<string>();
    kept.set(record.project, project);
    let title = record.title;
    if (project.has(foldTitle(title))) {
      const taken = new Set([...(used.get(record.project) ?? []), ...project]);
      title = freeTitle(record.title, taken);
    }
    project.add(foldTitle(title));
    result.set(item.itemId, title);
  }
  return result;
}

/** The order of a project's milestones: the open first, then by due date, the undated last, then by title, then by id. */
function byPlace(a: Milestone, b: Milestone): number {
  if (a.closed !== b.closed) {
    return a.closed ? 1 : -1;
  }
  if (a.dueDate !== b.dueDate) {
    return a.dueDate === null ? 1 : b.dueDate === null ? -1 : byText(a.dueDate, b.dueDate);
  }
  return byText(foldTitle(a.title), foldTitle(b.title)) || byText(a.title, b.title) || byText(a.id, b.id);
}

/**
 * The vault's milestones (UC-65): each a record of its issue project, encrypted with the project's content key. Every
 * change made here records an entry of the milestone's history (FR-HI-01): its creation, each edit, its closing and
 * reopening, its deletion and its restoring. It answers the projects through the seam a project's deletion asks its work
 * items and milestones through (UC-31's ProjectWorkItems, `project`), and the work items which milestone an issue names.
 */
export class Milestones {
  private readonly clock: Clock;
  private readonly newId: () => string;
  private readonly history: HistoryRecorder;
  private changing: Promise<unknown> = Promise.resolve();

  /** The projects' milestones as deleting a project needs them (UC-31): joined with WorkItems.project for Projects. */
  readonly project: ProjectWorkItems;

  constructor(private readonly options: MilestonesOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
    this.history = options.history ?? NO_HISTORY;
    this.project = {
      held: (projectId) => this.heldBy(projectId),
      move: (projectId, to) => this.oneAtATime(() => this.moveToProject(projectId, to)),
      trash: (projectId, trashedAt) => this.oneAtATime(() => this.trashWith(projectId, trashedAt)),
      trashedWith: (projectId, trashedAt) => this.trashedWith(projectId, trashedAt),
      open: () => Promise.resolve(new Map()),
      settle: () => this.settle(),
    };
  }

  /**
   * The milestones of the issue project with the key or identifier `keyOrId` (step 1, FR-IS-10), each with its state,
   * due date and progress: the open first, by due date, the undated last, then by title. ProjectNotFoundError without
   * the project; MilestoneProjectNotIssueError for a normal project, which has none.
   */
  async list(keyOrId: string): Promise<Milestone[]> {
    const project = await this.issueProject(keyOrId);
    const held = await this.held();
    const titles = settledMilestoneTitles(held);
    const progress = await this.progress();
    return held
      .filter(({ record }) => record.project === project.id)
      .map((each) => this.shown(each, titles, progress))
      .sort(byPlace);
  }

  /** The milestone `id` out of the Trash, of any project; null without it. */
  async get(id: string): Promise<Milestone | null> {
    const held = await this.held();
    const found = held.find(({ item }) => item.itemId === id);
    return found === undefined ? null : this.shown(found, settledMilestoneTitles(held), await this.progress());
  }

  /**
   * The milestone of the issue project `keyOrId` that `given` names (the CLI's `<milestone>`): its id, or the start of it,
   * in any case, or its title, ignoring case. MilestoneNotFoundError when none has it; MilestoneAmbiguousError when more
   * than one id starts with it.
   */
  async find(keyOrId: string, given: string): Promise<Milestone> {
    const project = await this.issueProject(keyOrId);
    const held = await this.held();
    const titles = settledMilestoneTitles(held);
    const found = this.named(
      held.filter(({ record }) => record.project === project.id),
      titles,
      given,
    );
    return this.shown(found, titles, await this.progress());
  }

  /** What every milestone out of the Trash is, as the issues show it, by id: WorkItems shows an issue's with it. */
  async refs(): Promise<Map<string, MilestoneRef>> {
    const held = await this.held();
    const titles = settledMilestoneTitles(held);
    return new Map(
      held.map(({ item, record }) => [
        item.itemId,
        {
          id: item.itemId,
          projectId: record.project,
          title: titles.get(item.itemId) ?? record.title,
          closed: record.closedAt !== null,
        },
      ]),
    );
  }

  /**
   * The milestone an issue of the project `projectId` is given (FR-IS-08, UC-62 AF-02): the one of that project `given`
   * names, by id or title, open, or closed when it is the issue's milestone already, `current` (a closed one is not
   * offered, but one set stays). MilestoneNotFoundError when the project has none such; MilestoneOfAnotherProjectError for
   * another project's milestone, by id; MilestoneClosedError for a closed one not set already.
   */
  async forIssue(projectId: string, given: string, current: string | null): Promise<string> {
    const held = await this.held();
    const titles = settledMilestoneTitles(held);
    const wanted = given.trim().toLowerCase();
    const own = held.filter(({ record }) => record.project === projectId);
    const found =
      own.find(({ item }) => item.itemId.toLowerCase() === wanted) ??
      own.find(({ item, record }) => foldTitle(titles.get(item.itemId) ?? record.title) === foldTitle(given.trim())) ??
      this.byPrefix(own, titles, given);
    if (found === undefined) {
      if (held.some(({ item }) => item.itemId.toLowerCase() === wanted)) {
        throw new MilestoneOfAnotherProjectError();
      }
      throw new MilestoneNotFoundError();
    }
    if (found.record.closedAt !== null && found.item.itemId !== current) {
      throw new MilestoneClosedError();
    }
    return found.item.itemId;
  }

  /**
   * Creates a milestone in the issue project `keyOrId` (step 2, FR-IS-07): a title of 1 to 200 characters, unique in the
   * project ignoring case (AF-01: MilestoneTitleRequiredError, MilestoneTitleTooLongError, MilestoneTitleTakenError), an
   * optional Markdown description and due date (MilestoneDateInvalidError), open, encrypted with the project's content
   * key, the first entry of its history recorded. An agent device creates milestones in its projects, the only ones it
   * holds (§7).
   */
  create(keyOrId: string, input: CreateMilestone): Promise<Milestone> {
    return this.oneAtATime(async () => {
      const title = checkedTitle(input.title);
      const description = checkedDescription(input.description);
      const dueDate = checkedDueDate(input.dueDate);
      const project = await this.issueProject(keyOrId);
      const held = await this.held();
      this.checkFree(held, project.id, null, title);
      const at = this.clock.now().getTime();
      const saved = await this.options.sync.save({
        itemId: this.newId(),
        kind: MILESTONE_KIND,
        name: MILESTONE_KIND,
        contentKeyId: project.contentKeyId,
        body: writeMilestoneRecord(
          { project: project.id, title, description, dueDate, closedAt: null, createdAt: at },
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
   * Changes the milestone `id` (step 2): each field given, checked as a new one's (AF-01), its own title free to it; only
   * the fields whose value changes are written, at this device's time, so another device's change to another field
   * survives the merge (FR-SY-06), and their history entry recorded; nothing changed saves nothing. MilestoneNotFoundError
   * without it. An agent device edits its projects' milestones (§7).
   */
  edit(id: string, changes: EditMilestone): Promise<Milestone> {
    return this.oneAtATime(() =>
      this.change(id, (held, all) => {
        const written: Record<string, unknown> = {};
        if (changes.title !== undefined) {
          const title = checkedTitle(changes.title);
          this.checkFree(all, held.record.project, held.item.itemId, title);
          if (title !== held.record.title) {
            written.title = title;
          }
        }
        if (changes.description !== undefined) {
          const description = checkedDescription(changes.description);
          if (description !== held.record.description) {
            written.description = description;
          }
        }
        if (changes.dueDate !== undefined) {
          const dueDate = checkedDueDate(changes.dueDate);
          if (dueDate !== held.record.dueDate) {
            written.dueDate = dueDate;
          }
        }
        return written;
      }),
    );
  }

  /**
   * Closes the milestone `id` (step 3, FR-IS-09), whether or not it has open issues, which stay as they are: its closing
   * time is written and its history entry recorded. Closed already, nothing changes. MilestoneNotFoundError without it.
   */
  close(id: string): Promise<Milestone> {
    return this.oneAtATime(() =>
      this.change(id, ({ record }) => (record.closedAt === null ? { closedAt: this.clock.now().getTime() } : {})),
    );
  }

  /** Reopens the milestone `id` (step 3, FR-IS-09); open already, nothing changes. MilestoneNotFoundError without it. */
  reopen(id: string): Promise<Milestone> {
    return this.oneAtATime(() => this.change(id, ({ record }) => (record.closedAt === null ? {} : { closedAt: null })));
  }

  /**
   * Undoes a change of the milestone `id` (UC-69 steps 2 and 3, FR-HI-04): gives back to each field in `values` the value
   * it had before the entry `undoes`, as its edit, closing and reopening change it, recorded as a new entry naming that
   * one. A title is checked as an edit checks it, one another milestone of the project has now refused
   * (MilestoneTitleTakenError); a due date likewise. Moved with its project's deletion (UC-31), it goes back to that
   * project while it is here, under its key and a free title (HistoryProjectGoneError otherwise). Nothing saved when a
   * value is refused; HistoryNothingToUndoError when it is as it was already. MilestoneNotFoundError without it.
   */
  undoChanges(id: string, values: Readonly<Record<string, unknown>>, undoes: string): Promise<Milestone> {
    return this.oneAtATime(async () => {
      const current = await this.one(id);
      let projectId = current.projectId;
      const extra: Partial<ItemChangeInput> = {};
      const goingTo = values.project;
      if (typeof goingTo === 'string' && goingTo !== current.projectId) {
        const project = await this.options.projects().get(goingTo);
        if (project?.kind !== 'Issue') {
          throw new HistoryProjectGoneError();
        }
        projectId = project.id;
        extra.contentKeyId = project.contentKeyId;
      }
      const changed = await this.saveChange(
        id,
        (held, all) => {
          const { record } = held;
          const moving = projectId !== record.project;
          const written: Record<string, unknown> = moving ? { project: projectId } : {};
          const title = 'title' in values ? checkedTitle(typeof values.title === 'string' ? values.title : '') : null;
          if (moving) {
            written.title = freeTitle(title ?? record.title, this.titlesOf(all, projectId));
          } else if (title !== null) {
            this.checkFree(all, projectId, held.item.itemId, title);
            written.title = title;
          }
          if ('description' in values) {
            written.description = checkedDescription(values.description as string | null);
          }
          if ('dueDate' in values) {
            written.dueDate = checkedDueDate(values.dueDate as string | null);
          }
          if ('closedAt' in values) {
            written.closedAt = typeof values.closedAt === 'number' ? values.closedAt : null;
          }
          const now: Record<string, unknown> = { ...record };
          return Object.fromEntries(
            Object.entries(written).filter(
              ([name, value]) => canonicalJson(now[name] ?? null) !== canonicalJson(value),
            ),
          );
        },
        extra,
        undoes,
      );
      if (!changed) {
        throw new HistoryNothingToUndoError();
      }
      return this.one(id);
    });
  }

  /**
   * Deletes the milestone `id` to the Trash (AF-02, FR-IS-11, UC-50 AF-04): its deletion time is written and its history
   * entry recorded, and it is cleared from each issue naming it, in the Trash or not, each a change with its own history
   * entry, so restoring it later does not put it back on them. AgentDeviceRefusedError on an agent device, naming the
   * rule (AF-03, FR-CL-12); MilestoneNotFoundError without it.
   */
  delete(id: string, { undoes }: UndoMark = {}): Promise<DeletedMilestone> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_DELETE_MILESTONES);
      const milestone = await this.get(id);
      if (milestone === null) {
        throw new MilestoneNotFoundError();
      }
      const trashedAt = this.clock.now();
      await this.saveChange(id, () => ({ trashedAt: trashedAt.getTime() }), { trashedAt }, undoes);
      const issues = await this.clearFromIssues(id);
      return { milestone, trashedAt, issues };
    });
  }

  /**
   * The open milestones due on or before `today`, YYYY-MM-DD (FR-TD-02, UC-38 step 2, the owner's decision of 2026-12-12
   * that only open milestones count), each with its project, whether it is overdue, and its open issues out of the Trash
   * not due by their own date on or before `today`, which the dashboard's due list has already; one left with none is not
   * listed. By due date, the oldest first, then by project, then by title.
   */
  async dueBy(today: string): Promise<DueMilestone[]> {
    const held = await this.held();
    const due = held.filter(
      ({ record }) => record.closedAt === null && record.dueDate !== null && record.dueDate <= today,
    );
    const workItems = this.options.workItems?.();
    if (due.length === 0 || workItems === undefined) {
      return [];
    }
    const titles = settledMilestoneTitles(held);
    const progress = await this.progress();
    const projects = new Map((await this.options.projects().list()).map((project) => [project.id, project]));
    const tasks = await workItems.tasks();
    const listed: DueMilestone[] = [];
    for (const each of due) {
      const project = projects.get(each.record.project);
      const id = each.item.itemId;
      const issues = tasks.filter(
        (task) => task.milestone?.id === id && !task.done && !(task.dueDate !== null && task.dueDate <= today),
      );
      if (project !== undefined && issues.length > 0) {
        const milestone = this.shown(each, titles, progress);
        listed.push({ milestone, project, overdue: (milestone.dueDate ?? today) < today, issues });
      }
    }
    return listed.sort(
      (a, b) =>
        byText(a.milestone.dueDate ?? '', b.milestone.dueDate ?? '') ||
        byText(foldTitle(a.project.name), foldTitle(b.project.name)) ||
        byText(foldTitle(a.milestone.title), foldTitle(b.milestone.title)) ||
        byText(a.milestone.id, b.milestone.id),
    );
  }

  /**
   * Saves the titles two devices' milestones settle on (FR-PJ-13's way, settledMilestoneTitles), on a full device, as the
   * projects' names are settled; an agent device shows them settled meanwhile. No history entry: every full device does
   * it alike from the records it synced. How many it changed.
   */
  settle(): Promise<number> {
    return this.oneAtATime(async () => {
      const held = await this.held();
      const titles = settledMilestoneTitles(held);
      const unsettled = held.filter(({ item, record }) => (titles.get(item.itemId) ?? record.title) !== record.title);
      if (unsettled.length === 0 || !(await this.onFullDevice())) {
        return 0;
      }
      let changed = 0;
      for (const { item } of unsettled) {
        try {
          await this.options.sync.save({
            itemId: item.itemId,
            kind: item.kind,
            name: item.name,
            contentKeyId: item.contentKeyId,
            body: changeRecord(item.body, { title: titles.get(item.itemId) }, this.clock.now().getTime()),
            expectedBody: item.body,
          });
          changed += 1;
        } catch (error) {
          // Changed meanwhile: the next settling reads it as it is now.
          if (!(error instanceof ItemChangedError)) {
            throw error;
          }
        }
      }
      return changed;
    });
  }

  // The Trash (UC-50 AF-04, UC-51 AF-04 and AF-05, UC-52) ---------------------------------------------------------------

  /**
   * The milestones in the Trash on their own (UC-51 step 1 for a milestone, FR-TR-02), each one entry under its title,
   * saying the project it was in, while this device holds its record, and whether that project is in the Trash, restored
   * with it (AF-04), or gone for good, so it needs an issue project picked (AF-05). Those deleted with their project are
   * its entry's (Projects.trashEntries). AgentDeviceRefusedError on an agent device.
   */
  async trashEntries(): Promise<TrashEntry[]> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_TRASH);
    const items = await this.options.items();
    const projects = this.options.projects();
    const entries: TrashEntry[] = [];
    for (const item of await items.ofKind(MILESTONE_KIND)) {
      const record = item.deleting === true ? null : readMilestoneRecord(item.body);
      if (record === null || item.trashedAt === null || deletedWithProject(item.kind, item.body, item.trashedAt)) {
        continue;
      }
      const projectItem = await items.get(record.project);
      const project = projectItem === null ? null : readProjectRecord(projectItem.body);
      const home = (await projects.get(record.project))?.kind === 'Issue';
      const inTrash = !home && projectItem?.trashedAt != null && projectItem.deleting !== true && project !== null;
      entries.push({
        id: item.itemId,
        kind: MILESTONE_KIND,
        path: record.title,
        trashedAt: item.trashedAt,
        files: [],
        folders: [],
        items: [{ itemId: item.itemId, kind: MILESTONE_KIND, path: record.title }],
        milestone: {
          project: project === null ? null : { id: record.project, name: project.name, key: project.key },
          withProject: inTrash,
          needsProject: !home && !inTrash,
        },
      });
    }
    return entries;
  }

  /**
   * Restores the milestone `id` from the Trash (UC-51 for a milestone, FR-TR-03): back in its issue project, under a
   * numbered title when another milestone of the project took its own since (FR-PJ-13's way); not back on the issues it
   * was cleared from, as nothing says it should. Its project in the Trash comes back with it first (VaultTrash.restore,
   * AF-04), so here it is IssueProjectInTrashError; gone for good, it goes into the issue project `into` names (AF-05),
   * as an issue does: IssueProjectNeededError without one, NoIssueProjectError when the vault has no issue project,
   * MilestoneProjectNotIssueError for a normal one, ProjectNotFoundError for none. `into` is for that only:
   * TrashProjectNotNeededError otherwise. TrashEntryNotFoundError when it is not in the Trash on its own;
   * TrashEntryInProjectError when it went with its project; AgentDeviceRefusedError on an agent device. Its restoring is
   * an entry of its history.
   */
  restoreFromTrash(id: string, into?: string, { undoes }: UndoMark = {}): Promise<RestoredMilestone> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_TRASH);
      const items = await this.options.items();
      const item = await items.get(id);
      const record = item?.kind === MILESTONE_KIND ? readMilestoneRecord(item.body) : null;
      if (item?.trashedAt == null || item.deleting === true || record === null) {
        throw new TrashEntryNotFoundError(id);
      }
      const { trashedAt } = item;
      if (deletedWithProject(item.kind, item.body, trashedAt)) {
        const project = await items.get(record.project);
        throw new TrashEntryInProjectError(project === null ? '' : (readProjectRecord(project.body)?.name ?? ''));
      }
      const own = await this.options.projects().get(record.project);
      const home = own?.kind === 'Issue' ? own : null;
      if (into !== undefined && home !== null) {
        throw new TrashProjectNotNeededError();
      }
      const project = home ?? (await this.issueProjectFor(record.project, into));
      const moved = project.id !== record.project;
      const title = freeTitle(record.title, this.titlesOf(await this.held(), project.id));
      const changes: Record<string, unknown> = { trashedAt: null };
      if (moved) {
        changes.project = project.id;
      }
      if (title !== record.title) {
        changes.title = title;
      }
      const saved = await this.options.sync.save({
        itemId: item.itemId,
        kind: item.kind,
        name: item.name,
        contentKeyId: project.contentKeyId,
        body: changeRecord(item.body, changes, this.clock.now().getTime()),
        trashedAt: null,
        expectedBody: item.body,
      });
      await this.history.record({
        itemId: saved.itemId,
        contentKeyId: saved.contentKeyId,
        before: item.body,
        after: saved.body,
        ...(undoes === undefined ? {} : { undoes }),
      });
      return { milestone: await this.one(id), project, from: record.title, moved, trashedAt };
    });
  }

  /**
   * Deletes the milestone `id`, in the Trash on its own, permanently (UC-52 for a milestone, FR-TR-04): it leaves the
   * Trash at once and waits to be deleted from the remote at the next sync. TrashEntryNotFoundError when it is not in the
   * Trash on its own; AgentDeviceRefusedError on an agent device.
   */
  deleteFromTrash(id: string): Promise<DeletedPermanently> {
    return this.oneAtATime(async () => {
      const entry = (await this.trashEntries()).find((each) => each.id === id);
      if (entry === undefined) {
        throw new TrashEntryNotFoundError(id);
      }
      const deleted = await this.options.sync.deletePermanently(id);
      return { entry, waiting: deleted !== null && !deleted.removed ? 1 : 0 };
    });
  }

  // UC-31's seam -------------------------------------------------------------------------------------------------------

  private async heldBy(projectId: string): Promise<HeldWorkItems> {
    return {
      workItems: 0,
      milestones: (await this.held()).filter(({ record }) => record.project === projectId).length,
    };
  }

  /**
   * Moves the project's milestones to the issue project `to` (UC-31 step 3, FR-PJ-10), with its issues, which keep
   * naming them: each saved under that project's content key, under a numbered title when one of that project's has its
   * own (FR-PJ-13's way), the oldest keeping theirs first; each move an entry of its history.
   */
  private async moveToProject(projectId: string, to: WorkItemsTarget): Promise<void> {
    const held = await this.held();
    const taken = this.titlesOf(held, to.projectId);
    for (const each of held.filter(({ record }) => record.project === projectId).sort(bySeniority)) {
      const title = freeTitle(each.record.title, taken);
      taken.add(foldTitle(title));
      await this.save(
        each,
        { project: to.projectId, ...(title === each.record.title ? {} : { title }) },
        {
          contentKeyId: to.contentKeyId,
        },
      );
    }
  }

  /** Puts the project's milestones in the Trash with it, at its time and marked with it (UC-31 step 3). */
  private async trashWith(projectId: string, trashedAt: Date): Promise<void> {
    const at = trashedAt.getTime();
    for (const { item } of (await this.held()).filter(({ record }) => record.project === projectId)) {
      await this.options.sync.save({
        itemId: item.itemId,
        kind: item.kind,
        name: item.name,
        contentKeyId: item.contentKeyId,
        body: changeRecord(item.body, { [DELETION_MARK]: at }, at),
        trashedAt,
        expectedBody: item.body,
      });
    }
  }

  private async trashedWith(projectId: string, trashedAt: Date): Promise<string[]> {
    const at = trashedAt.getTime();
    return (await (await this.options.items()).ofKind(MILESTONE_KIND))
      .filter((item) => item.deleting !== true && item.trashedAt?.getTime() === at)
      .filter((item) => deletedWithProject(item.kind, item.body, item.trashedAt))
      .filter((item) => readMilestoneRecord(item.body)?.project === projectId)
      .map((item) => item.itemId);
  }

  // ---------------------------------------------------------------------------------------------------------------------

  /** Runs `work` once every change of milestones before it ended, so two never take one title. */
  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.changing.then(work, work);
    this.changing = next.catch(() => undefined);
    return next;
  }

  /** The milestones out of the Trash this version reads, of every project. */
  private async held(): Promise<Held[]> {
    const held: Held[] = [];
    for (const item of await (await this.options.items()).ofKind(MILESTONE_KIND)) {
      const record = item.trashedAt === null && item.deleting !== true ? readMilestoneRecord(item.body) : null;
      if (record !== null) {
        held.push({ item, record });
      }
    }
    return held;
  }

  /** The folded titles the milestones of the project `projectId` settle on. */
  private titlesOf(held: readonly Held[], projectId: string): Set<string> {
    const titles = settledMilestoneTitles(held);
    return new Set(
      held
        .filter(({ record }) => record.project === projectId)
        .map(({ item, record }) => foldTitle(titles.get(item.itemId) ?? record.title)),
    );
  }

  /** Refuses `title` when another milestone of the project than `own` has it, ignoring case (AF-01). */
  private checkFree(held: readonly Held[], projectId: string, own: string | null, title: string): void {
    const titles = settledMilestoneTitles(held);
    const others = held.filter(({ item, record }) => record.project === projectId && item.itemId !== own);
    if (others.some(({ item, record }) => foldTitle(titles.get(item.itemId) ?? record.title) === foldTitle(title))) {
      throw new MilestoneTitleTakenError();
    }
  }

  /** The one of `held` that `given` names: its id, or the start of it, in any case, or its title ignoring case. */
  private named(held: readonly Held[], titles: ReadonlyMap<string, string>, given: string): Held {
    const wanted = given.trim().toLowerCase();
    const found =
      held.find(({ item }) => item.itemId.toLowerCase() === wanted) ??
      held.find(({ item, record }) => foldTitle(titles.get(item.itemId) ?? record.title) === foldTitle(given.trim())) ??
      this.byPrefix(held, titles, given);
    if (wanted === '' || found === undefined) {
      throw new MilestoneNotFoundError();
    }
    return found;
  }

  /**
   * The one of `held` whose id starts with `given`, of at least 8 characters (FR-CL-05); undefined when none does.
   * MilestoneAmbiguousError, listing them, when more than one does; IdPrefixTooShortError for a shorter start.
   */
  private byPrefix(held: readonly Held[], titles: ReadonlyMap<string, string>, given: string): Held | undefined {
    const found = matchingIds(held, given, ({ item }) => item.itemId);
    if (found.length > 1) {
      throw new MilestoneAmbiguousError(
        given.trim(),
        found.map(({ item, record }) => ({
          id: item.itemId,
          kind: 'milestone',
          title: titles.get(item.itemId) ?? record.title,
        })),
      );
    }
    return found[0];
  }

  /** The issue project with the key or identifier `keyOrId`: ProjectNotFoundError, MilestoneProjectNotIssueError. */
  private async issueProject(keyOrId: string): Promise<Project> {
    const project = await this.options.projects().get(keyOrId);
    if (project === null) {
      throw new ProjectNotFoundError();
    }
    if (project.kind !== 'Issue') {
      throw new MilestoneProjectNotIssueError();
    }
    return project;
  }

  /** The issue project a milestone whose own is not out of the Trash is restored into (UC-51 AF-04, AF-05). */
  private async issueProjectFor(projectId: string, into: string | undefined): Promise<Project> {
    const own = await (await this.options.items()).get(projectId);
    if (own?.trashedAt != null && own.deleting !== true && readProjectRecord(own.body) !== null) {
      throw new IssueProjectInTrashError();
    }
    const projects = this.options.projects();
    if (!(await projects.list()).some((each) => each.kind === 'Issue')) {
      throw new NoIssueProjectError();
    }
    if (into === undefined) {
      throw new IssueProjectNeededError();
    }
    return this.issueProject(into);
  }

  /**
   * The issues out of the Trash naming each milestone, as their own project's: how many there are, and how many are
   * closed (FR-IS-10). An issue naming a milestone of another project, which two devices' changes can leave, counts for
   * none.
   */
  private async progress(): Promise<Map<string, MilestoneProgress>> {
    const progress = new Map<string, MilestoneProgress>();
    const milestones = new Map((await this.held()).map(({ item, record }) => [item.itemId, record.project]));
    for (const item of await (await this.options.items()).ofKind(WORK_ITEM_KIND)) {
      const record = item.trashedAt === null && item.deleting !== true ? readWorkItemRecord(item.body) : null;
      if (record?.milestone == null || milestones.get(record.milestone) !== record.project) {
        continue;
      }
      const counted = progress.get(record.milestone) ?? { closed: 0, total: 0 };
      progress.set(record.milestone, {
        closed: counted.closed + (record.completedAt === null ? 0 : 1),
        total: counted.total + 1,
      });
    }
    return progress;
  }

  private shown(
    { item, record }: Held,
    titles: ReadonlyMap<string, string>,
    progress: ReadonlyMap<string, MilestoneProgress>,
  ): Milestone {
    return {
      id: item.itemId,
      projectId: record.project,
      title: titles.get(item.itemId) ?? record.title,
      description: record.description,
      dueDate: record.dueDate,
      closed: record.closedAt !== null,
      closedAt: record.closedAt,
      createdAt: record.createdAt,
      progress: progress.get(item.itemId) ?? { closed: 0, total: 0 },
    };
  }

  /** The milestone `id` out of the Trash: MilestoneNotFoundError without it. */
  private async one(id: string): Promise<Milestone> {
    const milestone = await this.get(id);
    if (milestone === null) {
      throw new MilestoneNotFoundError();
    }
    return milestone;
  }

  /**
   * Saves what `make` changes of the milestone `id` as it is now (nothing when it changes nothing), made again over it
   * when a sync changed it meanwhile, with its history entry. MilestoneNotFoundError without it.
   */
  private async change(
    id: string,
    make: (held: Held, all: readonly Held[]) => Record<string, unknown>,
  ): Promise<Milestone> {
    await this.saveChange(id, make);
    return this.one(id);
  }

  private async saveChange(
    id: string,
    make: (held: Held, all: readonly Held[]) => Record<string, unknown> | Promise<Record<string, unknown>>,
    extra: Partial<ItemChangeInput> = {},
    undoes?: string,
  ): Promise<boolean> {
    for (let tries = 1; ; tries++) {
      const all = await this.held();
      const held = all.find(({ item }) => item.itemId === id);
      if (held === undefined) {
        throw new MilestoneNotFoundError();
      }
      const changes = await make(held, all);
      if (Object.keys(changes).length === 0) {
        return false;
      }
      try {
        await this.save(held, changes, extra, undoes);
        return true;
      } catch (error) {
        if (error instanceof ItemChangedError && tries < CHANGE_TRIES) {
          continue;
        }
        throw error;
      }
    }
  }

  /** Saves `changes` to the milestone `held`, as it was read, at this device's time, with its history entry. */
  private async save(
    held: Held,
    changes: Record<string, unknown>,
    extra: Partial<ItemChangeInput> = {},
    undoes?: string,
  ): Promise<void> {
    const { item } = held;
    const saved = await this.options.sync.save({
      itemId: item.itemId,
      kind: item.kind,
      name: item.name,
      contentKeyId: item.contentKeyId,
      body: changeRecord(item.body, changes, this.clock.now().getTime()),
      expectedBody: item.body,
      ...extra,
    });
    await this.history.record({
      itemId: item.itemId,
      contentKeyId: saved.contentKeyId,
      before: item.body,
      after: saved.body,
      ...(undoes === undefined ? {} : { undoes }),
    });
  }

  /**
   * Clears the milestone `id` from every issue naming it, in the Trash or out of it (FR-IS-11), each a change with its
   * history entry, made again over one a sync changed meanwhile: how many.
   */
  private async clearFromIssues(id: string): Promise<number> {
    const items = await this.options.items();
    let cleared = 0;
    for (const first of await items.ofKind(WORK_ITEM_KIND)) {
      let item: LocalItem | null = first;
      for (let tries = 1; item !== null; tries++) {
        const record = item.deleting === true ? null : readWorkItemRecord(item.body);
        if (record?.milestone !== id) {
          break;
        }
        try {
          const saved = await this.options.sync.save({
            itemId: item.itemId,
            kind: item.kind,
            name: item.name,
            contentKeyId: item.contentKeyId,
            body: changeRecord(item.body, { milestone: null }, this.clock.now().getTime()),
            expectedBody: item.body,
          });
          await this.history.record({
            itemId: item.itemId,
            contentKeyId: saved.contentKeyId,
            before: item.body,
            after: saved.body,
          });
          cleared += 1;
          break;
        } catch (error) {
          if (!(error instanceof ItemChangedError) || tries >= CHANGE_TRIES) {
            throw error;
          }
          item = await items.get(first.itemId);
        }
      }
    }
    return cleared;
  }

  /** Whether this is a full device, which alone saves settled titles; an agent device is not (§7). */
  private async onFullDevice(): Promise<boolean> {
    try {
      await this.options.keys.requireFullDevice(AGENT_TASKS_IN_ITS_PROJECTS);
      return true;
    } catch (error) {
      if (error instanceof AgentDeviceRefusedError) {
        return false;
      }
      throw error;
    }
  }
}
