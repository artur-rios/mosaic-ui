import {
  AGENT_CHANGES_OWN_COMMENTS,
  AgentDeviceRefusedError,
  MosaicError,
  type Comment,
  type Comments,
  type Projects,
  type WorkItems,
} from '@mosaic/core';

import { UsageError } from '../output';
import type { Services } from '../services';
import { uploaded } from './note';
import { pulled, settled, vaultProjectsOver } from './project';
import { openSync, type OpenedSync } from './sync';
import { issueName, reported, requireKeys, type TaskReport } from './task';

type Warn = (code: string, message: string) => void;

/** A comment as `mosaic issue comment … --json` gives it (UC-64, FR-IS-13): kept within a major version (NFR-24). */
export interface CommentReport {
  id: string;
  /** The issue it is on, by its id. */
  issueId: string;
  /** Its Markdown. */
  body: string;
  /** The device that wrote it: its id and name, whether it is an agent device, and whether it is this one. */
  device: { id: string; name: string; agent: boolean; current: boolean };
  /** When it was written, ISO 8601. */
  createdAt: string;
  /** When its text last changed, ISO 8601; null when it never did. */
  editedAt: string | null;
  /** Whether this device may edit and delete it: a full device any comment, an agent device its own (FR-IS-14). */
  mayChange: boolean;
}

/** `mosaic issue comment <issue> --json`'s shape (UC-64 steps 2 and 3). */
export interface CommentAddedReport {
  /** The issue, as `mosaic task list` gives a work item: its `reference` is `app#12`, null while it is a draft. */
  issue: TaskReport;
  comment: CommentReport;
  /** Whether it was uploaded; false when it waits on this device for the next sync. */
  synced: boolean;
}

/** `mosaic issue comments <issue> --json`'s shape (UC-64 step 1). */
export interface CommentsReport {
  issue: TaskReport;
  /** Its thread, in the order the comments were written; a deleted comment is in none. */
  comments: CommentReport[];
}

/** `mosaic issue comment edit --json`'s shape (UC-64 step 4). */
export interface CommentEditedReport {
  comment: CommentReport;
  /** Whether its text changed; false when it was that text already. */
  changed: boolean;
  /** Whether it was uploaded; false when it waits on this device for the next sync. */
  synced: boolean;
}

/** `mosaic issue comment delete --json`'s shape (UC-64 step 4). */
export interface CommentDeletedReport {
  /** The comment as it was: gone from the thread on every device once synced, its text kept in the history. */
  comment: CommentReport;
  synced: boolean;
}

/** Where a comment's text comes from (FR-CL-10): the argument, --body-file or --stdin, exactly one of them. */
export interface CommentText {
  /** <body>: the text itself. */
  body?: string;
  /** --body-file: a file holding it. */
  bodyFile?: string;
  /** --stdin: standard input, read to its end. */
  stdin?: boolean;
}

/** The comment deletion was not confirmed at the terminal: nothing changed. */
export class CommentDeletionCancelledError extends MosaicError {
  constructor() {
    super('comment-deletion-cancelled', 'The comment was not deleted.');
  }
}

/** The text given one way, never waiting for it: a usage error naming the ways when none or more than one is given. */
async function textOf(services: Services, given: CommentText): Promise<string> {
  const ways = [given.body !== undefined, given.bodyFile !== undefined, given.stdin === true].filter(Boolean).length;
  if (ways === 0) {
    throw new UsageError('Give the comment’s text: as an argument, with --body-file <path>, or with --stdin.');
  }
  if (ways > 1) {
    throw new UsageError('Give the comment’s text one way only: as an argument, with --body-file, or with --stdin.');
  }
  if (given.body !== undefined) {
    return given.body;
  }
  const bytes =
    given.bodyFile === undefined
      ? await services.noteInput.readStdin()
      : await services.noteInput.readFile(given.bodyFile);
  return new TextDecoder().decode(bytes);
}

export function commentReport(comment: Comment): CommentReport {
  return {
    id: comment.id,
    issueId: comment.issueId,
    body: comment.body,
    device: { ...comment.device },
    createdAt: comment.createdAt.toISOString(),
    editedAt: comment.editedAt?.toISOString() ?? null,
    mayChange: comment.mayChange,
  };
}

/**
 * Runs `work` over the vault's projects, work items and comments after one sync, so the thread is the one every device
 * left; unreachable, as this device last synced it, a warning saying so. An agent device holds its projects' issues.
 */
async function overComments<T>(
  services: Services,
  warn: Warn,
  work: (vault: { opened: OpenedSync; projects: Projects; workItems: WorkItems; comments: Comments }) => Promise<T>,
): Promise<T> {
  const opened = await openSync(services, warn, 'sync comments');
  try {
    await requireKeys(opened);
    await pulled(opened.engine, warn);
    const vault = vaultProjectsOver(opened);
    await settled(opened, vault.projects);
    return await work({ opened, ...vault });
  } finally {
    opened.close();
  }
}

/**
 * `mosaic issue comment <issue> <body>` (UC-64 steps 2 and 3, FR-IS-12): writes the comment on the issue's thread, as
 * the argument, --body-file or --stdin give it, after one sync, with this device and the time, then one sync to upload
 * it. An empty comment or one over 65,536 characters is a usage error saying why (AF-01), as an issue no reference or id
 * names is; a task has no thread. Unreachable, it is written here and uploads at the next sync (NFR-14). An agent device
 * comments on its projects' issues.
 */
export async function addComment(
  services: Services,
  warn: Warn,
  options: CommentText & { issue: string },
): Promise<CommentAddedReport> {
  const text = await textOf(services, options);
  return overComments(services, warn, async ({ opened, projects, workItems, comments }) => {
    const issue = await workItems.findIssue(options.issue);
    const comment = await comments.add(issue.id, text);
    const synced = await uploaded(opened.engine, warn, 'created', 'comment');
    // As the sync left it: a draft is numbered by it.
    const now = (await workItems.task(issue.id)) ?? issue;
    return { issue: await reported(projects, workItems, now), comment: commentReport(comment), synced };
  });
}

/**
 * `mosaic issue comments <issue>` (UC-64 step 1, FR-IS-13): the issue's thread after one sync, in the order written, each
 * comment with its id, its device, marked when an agent device, its time and whether it was edited.
 */
export function listComments(services: Services, warn: Warn, options: { issue: string }): Promise<CommentsReport> {
  return overComments(services, warn, async ({ projects, workItems, comments }) => {
    const issue = await workItems.findIssue(options.issue);
    return {
      issue: await reported(projects, workItems, issue),
      comments: (await comments.of(issue.id)).map(commentReport),
    };
  });
}

/**
 * `mosaic issue comment edit <comment> <body>` (UC-64 step 4, FR-IS-14): gives the comment, by its id or the start of it,
 * the text given, checked as a new one's (AF-01), after one sync, then one sync to upload it; the same text changes
 * nothing. An agent device edits only the comments it wrote: another device's is refused naming the rule, exit 8
 * (AF-02).
 */
export async function editComment(
  services: Services,
  warn: Warn,
  options: CommentText & { comment: string },
): Promise<CommentEditedReport> {
  const text = await textOf(services, options);
  return overComments(services, warn, async ({ opened, comments }) => {
    const found = await comments.find(options.comment);
    const edited = await comments.edit(found.id, text);
    const changed = edited.body !== found.body;
    const synced = changed ? await uploaded(opened.engine, warn, 'saved', 'comment') : true;
    return { comment: commentReport(edited), changed, synced };
  });
}

/**
 * Asks whether to delete the comment at a terminal (FR-CL-10): it is removed at once, not kept in the Trash, and cannot be
 * restored. Without a terminal, or with --no-input, fails naming --yes; an answer other than yes cancels.
 */
async function confirmDeletion(services: Services, input: boolean): Promise<void> {
  if (!input || !services.terminal.interactive) {
    throw new UsageError('Deleting a comment asks you to confirm. Pass --yes to delete it without asking.');
  }
  const answer = await services.terminal.ask(
    'Delete the comment? It leaves the thread on every device, is not kept in the Trash, and cannot be restored; its text stays in the issue’s history. [y/N] ',
  );
  if (!/^y(es)?$/iu.test(answer.trim())) {
    throw new CommentDeletionCancelledError();
  }
}

/**
 * `mosaic issue comment delete <comment>` (UC-64 step 4, FR-IS-14): the comment, by its id or the start of it, deleted
 * after one sync once a person at a terminal confirmed it, or with --yes: it leaves the thread at once, and every other
 * device's at its next sync; its text stays in the issue's history. One sync then uploads the deletion, a revision like
 * any edit. An agent device deletes only the comments it wrote: another device's is refused naming the rule, exit 8
 * (AF-02).
 */
export function deleteComment(
  services: Services,
  warn: Warn,
  options: { comment: string; yes?: boolean; input: boolean },
): Promise<CommentDeletedReport> {
  return overComments(services, warn, async ({ opened, comments }) => {
    const found = await comments.find(options.comment);
    if (!found.mayChange) {
      // Refused before asking: the agent device may not delete it whatever the answer.
      throw new AgentDeviceRefusedError(AGENT_CHANGES_OWN_COMMENTS);
    }
    if (options.yes !== true) {
      await confirmDeletion(services, options.input);
    }
    const deleted = await comments.delete(found.id);
    return { comment: commentReport(deleted), synced: await uploaded(opened.engine, warn, 'deleted', 'comment') };
  });
}

/** A comment's id as listed: its first 8 characters, as tasks' are. */
function shortId(id: string): string {
  return id.slice(0, 8);
}

function byLine(comment: CommentReport): string {
  const who = comment.device.agent ? `${comment.device.name} (agent device)` : comment.device.name;
  const at = comment.createdAt.replace(/\.\d+Z$/u, 'Z');
  const edited = comment.editedAt === null ? '' : `, edited ${comment.editedAt.replace(/\.\d+Z$/u, 'Z')}`;
  return `${shortId(comment.id)}  ${who}, ${at}${edited}`;
}

function indented(body: string): string {
  return body
    .replace(/\s+$/u, '')
    .split('\n')
    .map((line) => (line === '' ? '' : `    ${line}`))
    .join('\n');
}

export function formatCommentAdded(report: CommentAddedReport): string {
  const done = `Commented on ${issueName(report.issue)} (comment ${shortId(report.comment.id)})`;
  return report.synced ? `${done}, and uploaded it.` : `${done}.`;
}

export function formatComments(report: CommentsReport): string {
  const name = issueName(report.issue);
  const title = `${name.charAt(0).toUpperCase()}${name.slice(1)}, ${report.issue.title}`;
  if (report.comments.length === 0) {
    return `${title}: no comments.`;
  }
  const count = report.comments.length === 1 ? '1 comment' : `${String(report.comments.length)} comments`;
  return [
    `${title}: ${count}.`,
    ...report.comments.map((comment) => `\n${byLine(comment)}\n${indented(comment.body)}`),
  ].join('\n');
}

export function formatCommentEdited(report: CommentEditedReport): string {
  const id = shortId(report.comment.id);
  if (!report.changed) {
    return `Comment ${id} has that text already.`;
  }
  return report.synced ? `Edited comment ${id}, and uploaded it.` : `Edited comment ${id}.`;
}

export function formatCommentDeleted(report: CommentDeletedReport): string {
  const done = `Deleted comment ${shortId(report.comment.id)}: its text stays in the issue’s history`;
  return report.synced ? `${done}, and the deletion is uploaded.` : `${done}.`;
}
