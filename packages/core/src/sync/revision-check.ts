import type { AccountDevice, DeviceKind, RemovedSigner } from '../devices/devices';
import { HISTORY_ENTRY_KIND, readHistoryEntry, verifyHistoryEntry } from '../history/history-records';
import { COMMENT_KIND, commentWriter } from '../projects/comment-records';
import {
  BOARD_COLUMN_KIND,
  MILESTONE_KIND,
  PROJECT_KIND,
  readViewRecord,
  VIEW_KIND,
  WORK_ITEM_KIND,
} from '../projects/project-records';
import { readFieldRecord } from './field-merge';
import { revisionNumber, type ItemRevision } from '../remotes/remote';
import { verifyRevision } from './revision-signature';

/**
 * Why a downloaded revision is rejected (UC-15 AF-08, FR-SY-21): its signer is not a device of the vault, its
 * signature is missing or not its signer's, its signer left the vault (removed, signed out) before the revision was
 * numbered, or its signer is an agent device that changed an item outside its projects, deleted one (FR-SY-22, System
 * Requirements Document §7) or deleted a view (UC-66 AF-04), created or changed a project or a column of its board (UC-28
 * AF-04, UC-29, UC-30), or
 * linked a work item to a note or unlinked one (UC-32 AF-06, UC-33), or changed a comment another device wrote (UC-64 AF-02),
 * or uploaded a history entry another device made, such as one re-encrypted for a moved work item, which only a full
 * device does (moved-work-item-records.ts); or a comment names as its writer another device than the one that signed its
 * first revision, or another than it named before (UC-64, FR-IS-12).
 */
export type RevisionRejection =
  | 'unknown-device'
  | 'bad-signature'
  | 'removed-device'
  | 'agent-outside-projects'
  | 'agent-deletion'
  | 'agent-project'
  | 'agent-link'
  | 'agent-comment'
  | 'agent-history'
  | 'comment-writer';

interface Signer {
  kind: DeviceKind;
  projects: string[] | null;
  signingPublicKey: Uint8Array;
  /** The last revision number its signature is accepted for; null for a device still on the list. */
  removedAtRevision: number | null;
  /** The revisions of a folder or drive its signature is accepted for after it left (UC-56). */
  revisions?: string[];
}

function signerOf(
  deviceId: string,
  devices: readonly AccountDevice[],
  removed: readonly RemovedSigner[],
): Signer | null {
  const id = deviceId.toLowerCase();
  const listed = devices.find((device) => device.id.toLowerCase() === id);
  if (listed !== undefined) {
    return { ...listed, removedAtRevision: null };
  }
  const left = removed.find((signer) => signer.id.toLowerCase() === id);
  // A removed agent device's projects went with it; the server held it to them while it could upload.
  return left === undefined ? null : { ...left, projects: null };
}

/**
 * Checks a downloaded `revision` against the vault's `devices` (the remote's device list) and the `removed` signers
 * before it is applied: null when it may be, or why not. `previouslyTrashed` is whether the device's own copy of the
 * item was in the Trash, null when it has none; an agent device that changes that is deleting or restoring, which it
 * may not.
 *
 * A removed signer's signature holds for revisions numbered up to its `removedAtRevision`, so what it wrote before it
 * left stays readable, and is rejected after it. An agent device's projects are what the list says; when the list
 * hides them (an agent device asking about another, or a removed agent device), only its signature is checked, the
 * server having already held it to its projects.
 */
export async function checkRevision(
  revision: ItemRevision,
  devices: readonly AccountDevice[],
  previouslyTrashed: boolean | null,
  removed: readonly RemovedSigner[] = [],
): Promise<RevisionRejection | null> {
  const signer = signerOf(revision.deviceId, devices, removed);
  if (signer === null) {
    return 'unknown-device';
  }
  if (!(await verifyRevision(signer.signingPublicKey, revision, revision.signature))) {
    return 'bad-signature';
  }
  if (
    signer.removedAtRevision !== null &&
    !(revisionNumber(revision.revision) <= signer.removedAtRevision) &&
    signer.revisions?.includes(revision.revision) !== true
  ) {
    return 'removed-device';
  }
  if (signer.kind !== 'Agent') {
    return null;
  }
  if (signer.projects !== null && !signer.projects.includes(revision.contentKeyId.toLowerCase())) {
    return 'agent-outside-projects';
  }
  const trashed = revision.trashedAt !== null;
  if (trashed !== (previouslyTrashed ?? false)) {
    return 'agent-deletion';
  }
  return null;
}

/**
 * Checks a revision, once decrypted, for what its kind says (System Requirements Document §7): 'agent-project' when an
 * agent device signed any revision of a project's record or of a column of its board. Only a full device creates a
 * project (UC-28 AF-04), renames it or gives it another key (UC-29, whose only actor is the User), settles its name or
 * key (FR-PJ-13), gives it another content key (UC-60), or adds, renames, reorders, removes or settles a board's columns
 * (UC-30, whose only actor is the User), so an agent device changes nothing of them: a server cannot tell a project's
 * records from its work items, and a folder or drive remote has no server. Null otherwise.
 */
export function checkProjectChange(
  revision: ItemRevision,
  kind: string,
  devices: readonly AccountDevice[],
  removed: readonly RemovedSigner[] = [],
): RevisionRejection | null {
  if (kind !== PROJECT_KIND && kind !== BOARD_COLUMN_KIND) {
    return null;
  }
  return signerOf(revision.deviceId, devices, removed)?.kind === 'Agent' ? 'agent-project' : null;
}

/**
 * Checks a work item, a milestone (UC-65) or a view (UC-66), once decrypted, against the project it names (UC-32, the
 * System Requirements Document §7): an agent device creates and changes work items, milestones and views in its projects
 * only, so its record must
 * name a project whose record this device holds under the revision's content key, `projectKeyId` (null when it holds no
 * such project). The server and
 * checkRevision hold the content key to the agent device's projects; this holds the project the work item names to that
 * key, so an agent device given one project cannot put a work item on another's board, the Inbox's included.
 * 'agent-outside-projects' when it does not; null otherwise, and for any other kind or signer.
 */
export function checkWorkItemProject(
  revision: ItemRevision,
  kind: string,
  projectKeyId: string | null,
  devices: readonly AccountDevice[],
  removed: readonly RemovedSigner[] = [],
): RevisionRejection | null {
  if (
    (kind !== WORK_ITEM_KIND && kind !== MILESTONE_KIND && kind !== VIEW_KIND) ||
    signerOf(revision.deviceId, devices, removed)?.kind !== 'Agent'
  ) {
    return null;
  }
  return projectKeyId?.toLowerCase() === revision.contentKeyId.toLowerCase() ? null : 'agent-outside-projects';
}

/** When the view whose record is `body` was deleted (UC-66); null while it is not, or for no view record. */
function viewRemovedAt(body: Uint8Array): number | null {
  return readViewRecord(body)?.removedAt ?? null;
}

/**
 * Checks a view, once decrypted (`body`), for its deletion (UC-66 AF-04, FR-VW-03, §7): an agent device adds, renames
 * and changes views in its projects, but deletes none, nor brings a deleted one back, which only a full device's settling
 * does. A view's deletion is a field of its record, not the Trash, which checkRevision sees: its revision must leave the
 * view deleted or not as the revision it was based on, `base`, had it, as this device holds it (null for a new view,
 * which is not deleted; undefined when this device does not hold that revision, which it then cannot tell). 'agent-deletion'
 * when it does not; null otherwise, and for any other kind or signer.
 */
export function checkViewChange(
  revision: ItemRevision,
  kind: string,
  body: Uint8Array,
  base: Uint8Array | null | undefined,
  devices: readonly AccountDevice[],
  removed: readonly RemovedSigner[] = [],
): RevisionRejection | null {
  if (kind !== VIEW_KIND || base === undefined || signerOf(revision.deviceId, devices, removed)?.kind !== 'Agent') {
    return null;
  }
  const before = base === null ? null : viewRemovedAt(base);
  return (viewRemovedAt(body) === null) === (before === null) ? null : 'agent-deletion';
}

/** The notes a work item's record `body` links to: its `link:` fields set (work-item-records.ts). */
function linksOf(body: Uint8Array): Set<string> {
  const fields = readFieldRecord(body)?.fields ?? {};
  return new Set(Object.keys(fields).filter((name) => name.startsWith('link:') && fields[name]?.v === true));
}

/**
 * Checks a work item, once decrypted (`body`), for its links (UC-32 AF-06, UC-33, §7): an agent device holds no notes, so
 * it links a work item to none and unlinks none. Its new work item links to no note; its change keeps the links of the
 * revision it was based on, `base`, the body of that revision as this device holds it: null for a new item, undefined
 * when this device does not hold that revision, which it then cannot tell, and leaves to the server, which holds the
 * device to its projects. 'agent-link' when it does not; null otherwise, and for any other kind or signer.
 */
export function checkWorkItemLinks(
  revision: ItemRevision,
  kind: string,
  body: Uint8Array,
  base: Uint8Array | null | undefined,
  devices: readonly AccountDevice[],
  removed: readonly RemovedSigner[] = [],
): RevisionRejection | null {
  if (
    kind !== WORK_ITEM_KIND ||
    base === undefined ||
    signerOf(revision.deviceId, devices, removed)?.kind !== 'Agent'
  ) {
    return null;
  }
  const links = linksOf(body);
  const before = base === null ? new Set<string>() : linksOf(base);
  const same = links.size === before.size && [...links].every((link) => before.has(link));
  return same ? null : 'agent-link';
}

/**
 * Whether a comment's first revision here is one a full device of the vault uploaded when it moved the vault here (UC-55
 * step 3): its writer is a former device, of the remote the vault left, and its signer a full device on the list. Every
 * item comes to a new remote from the device that moves it, so the writer of a comment made before the move never signs
 * its first revision here. An agent device never moves the vault.
 */
function movedHereBy(
  writer: string,
  signer: string,
  devices: readonly AccountDevice[],
  removed: readonly RemovedSigner[],
): boolean {
  return (
    removed.some((device) => device.former === true && device.id.toLowerCase() === writer) &&
    devices.some((device) => device.kind === 'Full' && device.id.toLowerCase() === signer)
  );
}

/**
 * Checks a comment, once decrypted (`body`), for the device it names as its writer (UC-64, FR-IS-12, FR-IS-14, BR-55, §7):
 * a comment's first revision is signed by the device it names, and no revision names another than the revision it was
 * based on, `base`, the body of that revision as this device holds it (null for a new comment, undefined when this device
 * does not hold it, and cannot tell); 'comment-writer' otherwise, whoever signed it. An agent device changes, deletes
 * included (a deletion is a revision, comment-records.ts), only the comments it wrote: 'agent-comment' for its revision
 * of a comment naming another writer. Null otherwise, for a comment of a format this version does not read (left alone,
 * as any record is), and for any other kind. A vault moved here (UC-55) is the one exception to the first rule: a full
 * device of the list signs the first revision here of a comment a former device wrote (`movedHereBy`).
 */
export function checkComment(
  revision: ItemRevision,
  kind: string,
  body: Uint8Array,
  base: Uint8Array | null | undefined,
  devices: readonly AccountDevice[],
  removed: readonly RemovedSigner[] = [],
): RevisionRejection | null {
  const writer = kind === COMMENT_KIND ? commentWriter(body)?.toLowerCase() : undefined;
  if (writer === undefined) {
    return null;
  }
  const signer = revision.deviceId.toLowerCase();
  if (revision.baseRevision === null && writer !== signer && !movedHereBy(writer, signer, devices, removed)) {
    return 'comment-writer';
  }
  const before = base === null || base === undefined ? null : commentWriter(base)?.toLowerCase();
  if (before !== null && before !== undefined && before !== writer) {
    return 'comment-writer';
  }
  return signerOf(revision.deviceId, devices, removed)?.kind === 'Agent' && writer !== signer ? 'agent-comment' : null;
}

/**
 * Checks a history entry, once decrypted (`body`), for the device it names (FR-HI-01, BR-46, §4.12): the entry's own
 * signature must be that device's, a device of the vault, listed or removed since (`devices`, `removed`), so an entry
 * says who made a change as a guarantee, whichever full device uploaded or re-encrypted it; an agent device uploads only
 * its own entries, never re-encrypting another device's (moved-work-item-records.ts, the owner's decision of
 * 2026-12-12); and an agent device changes no project and no board column (§7), and no comment another device wrote
 * (UC-64 AF-02), so its entry about one, by `heldOf` the item this device holds under the entry's item id (null when it
 * holds none, and cannot tell), is not taken. 'unknown-device' when it names no device of the vault; 'bad-signature' when
 * its signature is not that device's; 'agent-history' for an agent device's revision of an entry another device made;
 * 'agent-project' for an agent device's entry about a project or a column; 'agent-comment' for one about another
 * device's comment. Null otherwise, for an entry of a format this version does not read (left alone, as any record is),
 * and for any other kind.
 */
export async function checkHistoryEntry(
  revision: ItemRevision,
  kind: string,
  body: Uint8Array,
  devices: readonly AccountDevice[],
  removed: readonly RemovedSigner[],
  heldOf: (itemId: string) => Promise<{ kind: string; body: Uint8Array } | null>,
): Promise<RevisionRejection | null> {
  const entry = kind === HISTORY_ENTRY_KIND ? readHistoryEntry(revision.itemId, body) : null;
  if (entry === null) {
    return null;
  }
  const signer = signerOf(entry.device, devices, removed);
  if (signer === null) {
    return 'unknown-device';
  }
  if (!(await verifyHistoryEntry(signer.signingPublicKey, entry))) {
    return 'bad-signature';
  }
  if (
    signerOf(revision.deviceId, devices, removed)?.kind === 'Agent' &&
    revision.deviceId.toLowerCase() !== entry.device.toLowerCase()
  ) {
    return 'agent-history';
  }
  if (signer.kind === 'Agent') {
    const changed = await heldOf(entry.item);
    if (changed?.kind === PROJECT_KIND || changed?.kind === BOARD_COLUMN_KIND) {
      return 'agent-project';
    }
    const writer = changed?.kind === COMMENT_KIND ? commentWriter(changed.body) : null;
    if (writer !== null && writer.toLowerCase() !== entry.device.toLowerCase()) {
      return 'agent-comment';
    }
  }
  return null;
}
