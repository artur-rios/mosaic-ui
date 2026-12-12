import { LinkedNoteNotFoundError, MosaicError, type Task } from '@mosaic/core';

import type { Services } from '../services';
import { describeError } from '../output';
import { uploaded } from './note';
import { settled, vaultProjectsOver } from './project';
import { openSync, SyncOfflineError } from './sync';
import { DRAFT_ISSUE, descriptionOf, estimateOf, offerNote, reported, requireKeys, type TaskReport } from './task';

type Warn = (code: string, message: string) => void;

/** `mosaic issue create --json`'s shape (UC-61, FR-CL-08): kept within a major version (NFR-24). */
export interface IssueCreatedReport {
  /** `issue`, or `task` when the project is a normal one, which holds tasks (AF-06). */
  created: 'issue' | 'task';
  /** The work item created; an issue's `reference` is `app#12`, null while it is a draft. */
  workItem: TaskReport;
  /** Whether it is a draft without a number yet, kept with --draft: numbered at the next sync (AF-05). */
  draft: boolean;
  /** Whether it was uploaded; false when it waits on this device for the next sync. */
  synced: boolean;
}

export interface CreateIssueOptions {
  /** <project-key>: the issue project's key. */
  project: string;
  /** --title. */
  title: string;
  /** --description: Markdown. */
  description?: string;
  /** --description-file: a file holding the description. */
  descriptionFile?: string;
  /** --start, YYYY-MM-DD. */
  start?: string;
  /** --due, YYYY-MM-DD. */
  due?: string;
  /** --label, repeated. */
  labels?: string[];
  /** --estimate, as given on the command line. */
  estimate?: string;
  /** --note, a note's path, repeated: the notes it links to. */
  notes?: string[];
  /** --subtask, repeated, in order. */
  subtasks?: string[];
  /** --draft: offline, or when it cannot be numbered now, the draft is kept without its number. */
  draft: boolean;
  /** False with --no-input: nobody is asked to create a missing note. */
  input: boolean;
}

/** The issue was created but could not be numbered, and was not kept (UC-61 AF-05, FR-CL-08). */
export class IssueNotNumberedError extends MosaicError {
  constructor(reason: string) {
    super(
      'issue-not-numbered',
      `${reason} The issue could not be numbered, and was not kept: try again, or give --draft to keep it as a draft.`,
    );
  }
}

/**
 * `mosaic issue create <project-key>` (UC-61, FR-CL-08): an issue with the title and details given, at the end of its
 * project's board's first column, after one sync so the board is the one every device left; then one sync, which
 * numbers it (FR-SY-23) and uploads it, and it is reported with its reference, `app#12`. Each refusal is a usage error
 * saying why (AF-01, AF-02); a link to a note that does not exist is offered for creation at a terminal, as for tasks.
 * Unreachable, it fails before anything is created, exit 6 (AF-05), unless --draft, which creates the draft, numbered at
 * the next sync, a warning saying so; and an issue the sync could not number is not kept without --draft. In a normal
 * project, a task is created instead, and the report says so (AF-06). An agent device creates issues in its projects.
 */
export async function createIssue(
  services: Services,
  warn: Warn,
  options: CreateIssueOptions,
): Promise<IssueCreatedReport> {
  const description = await descriptionOf(services, options);
  const opened = await openSync(services, warn, 'create issues');
  try {
    await requireKeys(opened);
    const first = await opened.engine.sync();
    if (first.state.status === 'offline') {
      if (!options.draft) {
        throw new SyncOfflineError(first.state.pending);
      }
      warn('projects-out-of-date', 'The server cannot be reached: the projects are as this device last synced them.');
    } else if (first.state.status !== 'synced') {
      warn('projects-out-of-date', 'The sync did not finish: the projects are as this device last synced them.');
    }
    const { projects, workItems } = vaultProjectsOver(opened);
    await settled(opened, projects);
    const input = {
      project: options.project,
      title: options.title,
      ...(description === undefined ? {} : { description }),
      ...(options.start === undefined ? {} : { startDate: options.start }),
      ...(options.due === undefined ? {} : { dueDate: options.due }),
      ...(options.estimate === undefined ? {} : { estimate: estimateOf(options.estimate) }),
      tags: options.labels ?? [],
      links: options.notes ?? [],
      subtasks: options.subtasks ?? [],
    };
    let made: Task | null = null;
    while (made === null) {
      try {
        made = await workItems.createIssue(input);
      } catch (error) {
        if (!(error instanceof LinkedNoteNotFoundError)) {
          throw error;
        }
        await offerNote(services, opened, options, error);
      }
    }
    if (made.kind === 'Task') {
      return {
        created: 'task',
        workItem: await reported(projects, workItems, made),
        draft: false,
        synced: await uploaded(opened.engine, warn, 'created', 'task'),
      };
    }
    const id = made.id;
    let reason: string | null = null;
    let synced = false;
    try {
      const done = await opened.engine.sync();
      synced = done.state.status === 'synced' && done.pending === 0;
      if (done.state.status === 'offline') {
        reason = 'The server cannot be reached.';
      } else if (done.state.status !== 'synced') {
        reason = 'The sync did not finish.';
      }
    } catch (error) {
      reason = describeError(error).message;
    }
    const issue = (await workItems.task(id)) ?? made;
    if (issue.number === null) {
      if (!options.draft) {
        await workItems.discardDraft(id);
        // What the discarding left to delete goes now, when it can: the history uploaded before the numbering failed.
        await opened.engine.sync().catch(() => undefined);
        throw reason === 'The server cannot be reached.'
          ? new SyncOfflineError(0)
          : new IssueNotNumberedError(reason ?? 'The project’s issue counter could not be read.');
      }
      warn(
        'issue-draft',
        `${reason ?? 'The issue could not be numbered.'} It is a draft with no number yet, numbered and uploaded at the next sync (\`mosaic sync\`).`,
      );
      return { created: 'issue', workItem: await reported(projects, workItems, issue), draft: true, synced: false };
    }
    if (!synced) {
      warn('sync-pending', 'The sync did not finish: the issue waits on this device and uploads at the next sync.');
    }
    return { created: 'issue', workItem: await reported(projects, workItems, issue), draft: false, synced };
  } finally {
    opened.close();
  }
}

export function formatIssueCreated(report: IssueCreatedReport): string {
  const { project, column, reference } = report.workItem;
  if (report.created === 'task') {
    const done = `${project.name} (key ${project.key}) is a normal project, which holds tasks: created a task in column ${column.name} instead`;
    return report.synced ? `${done}, and uploaded it.` : `${done}.`;
  }
  if (report.draft || reference === null) {
    return `Created the issue in ${project.name} (key ${project.key}), column ${column.name}: ${DRAFT_ISSUE}.`;
  }
  const done = `Created issue ${reference} in ${project.name}, column ${column.name}`;
  return report.synced ? `${done}, and uploaded it.` : `${done}.`;
}
