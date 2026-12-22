import { AgentDeviceRefusedError, NotSignedInError } from '../accounts/errors';
import type { DeviceKind } from '../devices/devices';
import { MosaicError } from '../errors';
import { AmbiguousIdError, matchingIds, titleOfText, type IdMatch } from '../id-prefix';
import { HistoryNothingToUndoError } from '../history/history-errors';
import { NO_HISTORY, type HistoryRecorder } from '../history/item-history';
import { systemClock, type Clock } from '../platform/clock';
import { ANOTHER_DEVICE, ItemChangedError, type ItemChangeInput, type SigningDevice } from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import { randomUuid } from '../vault/content-keys';
import { AGENT_CHANGES_OWN_COMMENTS } from '../vault/project-content-keys';
import {
  COMMENT_KIND,
  deleteCommentRecord,
  editCommentRecord,
  MAX_COMMENT_LENGTH,
  readCommentRecord,
  restoreCommentRecord,
  writeCommentRecord,
  type CommentRecord,
} from './comment-records';
import { WORK_ITEM_KIND } from './project-records';
import { IssueNotFoundError } from './task-fields';
import { readWorkItemRecord } from './work-item-records';
import type { UndoMark } from './work-items';

/** AF-01: the comment is empty, or only blanks. */
export class CommentBodyRequiredError extends MosaicError {
  constructor() {
    super('comment-body-required', 'A comment needs some text.');
  }
}

/** AF-01: the comment is longer than 65,536 characters (FR-IS-12). */
export class CommentBodyTooLongError extends MosaicError {
  constructor() {
    super(
      'comment-body-too-long',
      `A comment has at most ${MAX_COMMENT_LENGTH.toLocaleString('en-US')} characters: split it into two comments.`,
    );
  }
}

/** The comment asked for is not one this device holds in a thread: deleted, or no comment's id. */
export class CommentNotFoundError extends MosaicError {
  constructor() {
    super('comment-not-found', 'There is no such comment: it was deleted, or its id is not that of a comment.');
  }
}

/** The start of an id given is the start of more than one comment's. */
export class CommentAmbiguousError extends AmbiguousIdError {
  constructor(given: string, matches: readonly IdMatch[]) {
    super(
      'comment-ambiguous',
      `${String(matches.length)} comments have an id starting with “${given}”: give more of it.`,
      matches,
    );
  }
}

/** The device that wrote a comment, as its thread shows it (FR-IS-13). */
export interface CommentDevice {
  id: string;
  /** Its name on the device list; "another device" when the list does not name it, or cannot be read. */
  name: string;
  /** Whether it is an agent device, which the thread marks; false when the list cannot say. */
  agent: boolean;
  /** Whether it is this device. */
  current: boolean;
}

/** A comment in an issue's thread (§4.12 Comment). */
export interface Comment {
  id: string;
  /** The issue it is on. */
  issueId: string;
  /** Its Markdown. */
  body: string;
  device: CommentDevice;
  createdAt: Date;
  /** When its text last changed; null when it never did. */
  editedAt: Date | null;
  /** Whether this device may edit and delete it (FR-IS-14): a full device any comment, an agent device its own. */
  mayChange: boolean;
}

export interface CommentsOptions {
  items: () => Promise<{ ofKind(kind: string): Promise<LocalItem[]>; get(itemId: string): Promise<LocalItem | null> }>;
  /** What saves the comments: the SyncEngine. */
  sync: { save(change: ItemChangeInput): Promise<LocalItem> };
  /** Tells a full device from an agent device (§7): ProjectContentKeys. */
  keys: { requireFullDevice(refusal: string): Promise<void> };
  /** This device, which writes the comments made here; null when signed out. */
  device: () => Promise<SigningDevice | null>;
  /** A device's name and kind, from the device list (SyncEngine.deviceOf); none named when absent. */
  devices?: (deviceId: string) => Promise<{ name: string; kind: DeviceKind | null }>;
  /** What records every change made here as an entry of the comment's history (FR-HI-01): ItemHistory. */
  history?: HistoryRecorder;
  clock?: Clock;
  newId?: () => string;
}

/** A comment's record as this device holds it, in a thread. */
interface Held {
  item: LocalItem;
  record: CommentRecord;
}

/** How many times an edit or a deletion is made again when a sync changed the comment meanwhile. */
const CHANGE_TRIES = 3;

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The text of a comment as it is kept (AF-01): as given, refused when blank or longer than 65,536 characters. */
function checkedBody(body: string): string {
  if (body.trim() === '') {
    throw new CommentBodyRequiredError();
  }
  // Counted in characters as Unicode counts them (code points), as a title is.
  if (Array.from(body).length > MAX_COMMENT_LENGTH) {
    throw new CommentBodyTooLongError();
  }
  return body;
}

/**
 * The issues' threads (UC-64, FR-IS-12 to FR-IS-14, BR-55): each comment a record of its own (comment-records.ts),
 * encrypted with its issue's content key, carrying the device that wrote it. A full device writes comments and edits or
 * deletes any; an agent device writes comments on its projects' issues, which are all it holds, and edits or deletes
 * only its own (AgentDeviceRefusedError, naming the rule). Each change records an entry of the comment's history, naming
 * its issue (FR-HI-01). A deletion is an upload like any edit, the text emptied, and wins over an edit made meanwhile;
 * its history entry keeps the text.
 */
export class Comments {
  private readonly clock: Clock;
  private readonly newId: () => string;
  private readonly history: HistoryRecorder;
  private changing: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: CommentsOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
    this.history = options.history ?? NO_HISTORY;
  }

  /**
   * The thread of the issue `issueId` (step 1, FR-IS-13): its comments out of deletion, in the order they were written,
   * then by id, each with its device's name and whether it is an agent device. IssueNotFoundError when this device holds
   * no such issue out of the Trash.
   */
  async of(issueId: string): Promise<Comment[]> {
    await this.issue(issueId);
    const held = (await this.held()).filter(({ record }) => record.workItem === issueId);
    return this.shown(
      held.sort((a, b) => a.record.createdAt - b.record.createdAt || byText(a.item.itemId, b.item.itemId)),
    );
  }

  /**
   * The comment `given` names (the CLI's `<comment>`): its id, or the start of it, in any case, among the comments in a
   * thread. CommentNotFoundError when none has it; CommentAmbiguousError when more than one id starts with it.
   */
  async find(given: string): Promise<Comment> {
    const found = matchingIds(await this.held(), given, ({ item }) => item.itemId);
    const [only] = found;
    if (only === undefined) {
      throw new CommentNotFoundError();
    }
    if (found.length > 1) {
      const shown = await this.shown(found);
      throw new CommentAmbiguousError(
        given.trim(),
        shown.map((comment) => ({ id: comment.id, kind: 'comment', title: titleOfText(comment.body) })),
      );
    }
    const [comment] = await this.shown([only]);
    if (comment === undefined) {
      throw new CommentNotFoundError();
    }
    return comment;
  }

  /**
   * Writes `body` on the issue `issueId`'s thread (steps 2 and 3, FR-IS-12): Markdown of 1 to 65,536 characters (AF-01,
   * CommentBodyRequiredError, CommentBodyTooLongError), with this device and the time, encrypted with the issue's
   * content key, and records its history entry. IssueNotFoundError without such an issue out of the Trash: a task has
   * no thread. An agent device comments on its projects' issues, the only ones it holds.
   */
  add(issueId: string, body: string): Promise<Comment> {
    return this.oneAtATime(async () => {
      const text = checkedBody(body);
      const issue = await this.issue(issueId);
      const device = await this.signer();
      const after = writeCommentRecord({
        workItem: issueId,
        body: text,
        device: device.id,
        createdAt: this.clock.now().getTime(),
      });
      const saved = await this.options.sync.save({
        itemId: this.newId(),
        kind: COMMENT_KIND,
        name: COMMENT_KIND,
        contentKeyId: issue.contentKeyId,
        body: after,
      });
      await this.history.record({
        itemId: saved.itemId,
        contentKeyId: saved.contentKeyId,
        before: null,
        after: saved.body,
        workItem: issueId,
      });
      return this.one(saved);
    });
  }

  /**
   * Gives the comment `id` the text `body` (step 4), checked as a new one's (AF-01), with the time it was edited, and
   * records its history entry; the same text saves nothing. A later edit on another device wins the merge (FR-SY-06),
   * a deletion any. CommentNotFoundError for a deleted comment; an agent device's edit of another device's comment is
   * refused, naming the rule (AF-02, FR-IS-14).
   */
  edit(id: string, body: string, { undoes }: UndoMark = {}): Promise<Comment> {
    return this.oneAtATime(async () => {
      const text = checkedBody(body);
      const { held, saved } = await this.change(
        id,
        (now) => (now.record.body === text ? null : editCommentRecord(now.item.body, text, this.clock.now().getTime())),
        undoes,
      );
      if (saved === null && undoes !== undefined) {
        throw new HistoryNothingToUndoError();
      }
      return this.one(saved ?? held.item);
    });
  }

  /**
   * Deletes the comment `id` (step 4, FR-IS-14): it leaves the thread at once, on every device once synced, by a revision
   * that empties it (comment-records.ts), never kept in the Trash and never restored; its history entry keeps its text,
   * so it stays in the issue's history. Answers the comment as it was. CommentNotFoundError when it is deleted already;
   * an agent device's deletion of another device's comment is refused, naming the rule (AF-02).
   */
  delete(id: string, { undoes }: UndoMark = {}): Promise<Comment> {
    return this.oneAtATime(async () => {
      const { held } = await this.change(
        id,
        (now) => deleteCommentRecord(now.item.body, this.clock.now().getTime()),
        undoes,
      );
      const [was] = await this.shown([held]);
      if (was === undefined) {
        throw new CommentNotFoundError();
      }
      return was;
    });
  }

  /**
   * Writes the deleted comment `id` back with the text `body` (UC-69 AF-02, FR-HI-04), the text its deletion's history
   * entry kept: a new revision of it, in its thread again with its device and time, the deletion's mark cleared, checked
   * as a new comment's text is (AF-01), recorded as an entry naming the entry `undoes`, the deletion. Its issue must be
   * here, out of the Trash (IssueNotFoundError). CommentNotFoundError when no deleted comment has the id; a full device's
   * only: an agent device never undoes (§7).
   */
  restoreDeleted(id: string, body: string, undoes: string): Promise<Comment> {
    return this.oneAtATime(async () => {
      const text = checkedBody(body);
      for (let tries = 1; ; tries++) {
        const item = await (await this.options.items()).get(id);
        const record = item === null || item.deleting === true ? null : readCommentRecord(item.body);
        if (item === null || record?.deletedAt == null) {
          throw new CommentNotFoundError();
        }
        await this.issue(record.workItem);
        try {
          const saved = await this.options.sync.save({
            itemId: item.itemId,
            kind: item.kind,
            name: item.name,
            contentKeyId: item.contentKeyId,
            body: restoreCommentRecord(item.body, text, this.clock.now().getTime()),
            expectedBody: item.body,
          });
          await this.history.record({
            itemId: saved.itemId,
            contentKeyId: saved.contentKeyId,
            before: item.body,
            after: saved.body,
            workItem: record.workItem,
            undoes,
          });
          return await this.one(saved);
        } catch (error) {
          if (error instanceof ItemChangedError && tries < CHANGE_TRIES) {
            continue;
          }
          throw error;
        }
      }
    });
  }

  /**
   * Saves what `make` makes of the comment `id` as it is now, unless it makes nothing (null), and records its history;
   * made again from the comment as it is when a sync changed it meanwhile. Answers the comment as it was read, and as it
   * was saved (null when nothing was). CommentNotFoundError when it is not in a thread; AgentDeviceRefusedError for an
   * agent device's change of another device's comment.
   */
  private async change(
    id: string,
    make: (held: Held) => Uint8Array | null,
    undoes?: string,
  ): Promise<{ held: Held; saved: LocalItem | null }> {
    for (let tries = 1; ; tries++) {
      const held = (await this.held()).find(({ item }) => item.itemId === id);
      if (held === undefined) {
        throw new CommentNotFoundError();
      }
      await this.requireMayChange(held.record);
      const after = make(held);
      if (after === null) {
        return { held, saved: null };
      }
      try {
        const saved = await this.options.sync.save({
          itemId: held.item.itemId,
          kind: held.item.kind,
          name: held.item.name,
          contentKeyId: held.item.contentKeyId,
          body: after,
          expectedBody: held.item.body,
        });
        await this.history.record({
          itemId: saved.itemId,
          contentKeyId: saved.contentKeyId,
          before: held.item.body,
          after: saved.body,
          workItem: held.record.workItem,
          ...(undoes === undefined ? {} : { undoes }),
        });
        return { held, saved };
      } catch (error) {
        if (error instanceof ItemChangedError && tries < CHANGE_TRIES) {
          continue;
        }
        throw error;
      }
    }
  }

  /** Refuses an agent device a comment another device wrote (AF-02, FR-IS-14, BR-55). */
  private async requireMayChange(record: CommentRecord): Promise<void> {
    if (await this.onFullDevice()) {
      return;
    }
    const device = await this.signer();
    if (device.id.toLowerCase() !== record.device.toLowerCase()) {
      throw new AgentDeviceRefusedError(AGENT_CHANGES_OWN_COMMENTS);
    }
  }

  /** The issue `issueId` as this device holds it out of the Trash; IssueNotFoundError otherwise, or for a task. */
  private async issue(issueId: string): Promise<LocalItem> {
    const item = await (await this.options.items()).get(issueId);
    if (
      item?.kind !== WORK_ITEM_KIND ||
      item.trashedAt !== null ||
      item.deleting === true ||
      readWorkItemRecord(item.body)?.kind !== 'Issue'
    ) {
      throw new IssueNotFoundError();
    }
    return item;
  }

  /** The comments this device holds in a thread: out of deletion, of a format it reads. */
  private async held(): Promise<Held[]> {
    const held: Held[] = [];
    for (const item of await (await this.options.items()).ofKind(COMMENT_KIND)) {
      const record = item.trashedAt === null && item.deleting !== true ? readCommentRecord(item.body) : null;
      if (record !== null && record.deletedAt === null) {
        held.push({ item, record });
      }
    }
    return held;
  }

  /** The comment `item` saved, as its thread shows it; CommentNotFoundError when it is out of the thread. */
  private async one(item: LocalItem): Promise<Comment> {
    const record = readCommentRecord(item.body);
    const [comment] = record?.deletedAt !== null ? [] : await this.shown([{ item, record }]);
    if (comment === undefined) {
      throw new CommentNotFoundError();
    }
    return comment;
  }

  /** `held` as their thread shows them, each device looked up once. */
  private async shown(held: readonly Held[]): Promise<Comment[]> {
    const full = held.length === 0 ? true : await this.onFullDevice();
    const me = held.length === 0 ? null : await this.options.device();
    const devices = new Map<string, Promise<{ name: string; kind: DeviceKind | null }>>();
    const deviceOf = (id: string) => {
      const key = id.toLowerCase();
      let found = devices.get(key);
      if (found === undefined) {
        found =
          this.options.devices?.(id).catch(() => ({ name: ANOTHER_DEVICE, kind: null })) ??
          Promise.resolve({ name: ANOTHER_DEVICE, kind: null });
        devices.set(key, found);
      }
      return found;
    };
    return Promise.all(
      held.map(async ({ item, record }) => {
        const { name, kind } = await deviceOf(record.device);
        const current = me !== null && me.id.toLowerCase() === record.device.toLowerCase();
        return {
          id: item.itemId,
          issueId: record.workItem,
          body: record.body,
          device: { id: record.device, name, agent: kind === 'Agent', current },
          createdAt: new Date(record.createdAt),
          editedAt: record.editedAt === null ? null : new Date(record.editedAt),
          mayChange: full || current,
        };
      }),
    );
  }

  /** This device, which signs what it writes; NotSignedInError when signed out. */
  private async signer(): Promise<SigningDevice> {
    const device = await this.options.device();
    if (device === null) {
      throw new NotSignedInError();
    }
    return device;
  }

  /** Whether this is a full device; an agent device is not (§7). */
  private async onFullDevice(): Promise<boolean> {
    try {
      await this.options.keys.requireFullDevice(AGENT_CHANGES_OWN_COMMENTS);
      return true;
    } catch (error) {
      if (error instanceof AgentDeviceRefusedError) {
        return false;
      }
      throw error;
    }
  }

  /** Runs `work` after the change before it, so two changes never read one comment at once. */
  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.changing.then(work, work);
    this.changing = next.catch(() => undefined);
    return next;
  }
}
