import { MosaicError } from '../errors';

// A work item's today plan (UC-39, FR-TD-04, FR-TD-05, the System Requirements Document §4.11 TodayPlan): the day it was
// added to today for, kept as the field `plannedFor` of its record (work-item-records.ts), so it syncs to every device
// and merges as the work item's other fields do. Adding records today on the device's calendar; removing deletes it.
// The dashboard lists an open work item planned for today or an earlier day until it is done (BR-22, FR-TD-03).

/** What a work item offers for today (UC-39 step 1): to add it, to remove it, or nothing. */
export type TodayOffer = 'add' | 'remove' | null;

/**
 * What the work item `task` offers for today, `today` being YYYY-MM-DD on the device's calendar: a planned one, to
 * remove it, while it is open; an open one neither planned nor due today or overdue, to add it. Nothing for a done one
 * (AF-02), nor for one due today or overdue, which is on today already (AF-01). One in the Trash is shown nowhere.
 */
export function todayOffer(
  task: { done: boolean; dueDate: string | null; plannedFor: string | null },
  today: string,
): TodayOffer {
  if (task.done) {
    return null;
  }
  if (task.plannedFor !== null) {
    return 'remove';
  }
  return task.dueDate !== null && task.dueDate <= today ? null : 'add';
}

/** UC-39 AF-02: a done work item is not added to today; a closed issue is said so, not done (UC-63), its code the same. */
export class TaskDoneError extends MosaicError {
  constructor(kind: 'Task' | 'Issue' = 'Task') {
    super(
      'task-done',
      kind === 'Issue'
        ? 'The issue is closed: only an open issue can be added to today.'
        : 'The task is done: only an open task can be added to today.',
    );
  }
}

/** UC-39 AF-01: a work item due today or overdue is on today already. */
export class TaskAlreadyDueError extends MosaicError {
  constructor() {
    super('task-already-due', 'The task is due today or overdue: it is on today already.');
  }
}

/** UC-39: a work item has one today plan at most. */
export class TaskAlreadyPlannedError extends MosaicError {
  constructor(readonly plannedFor: string) {
    super('task-already-planned', `The task is planned already, for ${plannedFor}.`);
  }
}

/** UC-39 step 3: there is no plan to remove. */
export class TaskNotPlannedError extends MosaicError {
  constructor() {
    super('task-not-planned', 'The task is not planned for today: there is nothing to remove.');
  }
}
