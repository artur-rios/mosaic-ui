import type { AccountDevice, DeviceKind, RemovedSigner } from '../devices/devices';
import { HISTORY_ENTRY_KIND, readHistoryEntry, verifyHistoryEntry } from '../history/history-records';
import { BOARD_COLUMN_KIND, PROJECT_KIND, WORK_ITEM_KIND } from '../projects/project-records';
import { readFieldRecord } from './field-merge';
import type { ItemRevision } from '../remotes/remote';
import { verifyRevision } from './revision-signature';

/**
 * Why a downloaded revision is rejected (UC-15 AF-08, FR-SY-21): its signer is not a device of the vault, its
 * signature is missing or not its signer's, its signer left the vault (removed, signed out) before the revision was
 * numbered, or its signer is an agent device that changed an item outside its projects, deleted one (FR-SY-22, System
 * Requirements Document §7), created or changed a project or a column of its board (UC-28 AF-04, UC-29, UC-30), or
 * linked a work item to a note or unlinked one (UC-32 AF-06, UC-33).
 */
export type RevisionRejection =
  | 'unknown-device'
  | 'bad-signature'
  | 'removed-device'
  | 'agent-outside-projects'
  | 'agent-deletion'
  | 'agent-project'
  | 'agent-link';

interface Signer {
  kind: DeviceKind;
  projects: string[] | null;
  signingPublicKey: Uint8Array;
  /** The last revision number its signature is accepted for; null for a device still on the list. */
  removedAtRevision: number | null;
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
  if (signer.removedAtRevision !== null && !(Number(revision.revision) <= signer.removedAtRevision)) {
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
 * Checks a work item, once decrypted, against the project it names (UC-32, the System Requirements Document §7): an agent
 * device creates and changes work items in its projects only, so its work item must name a project whose record this
 * device holds under the revision's content key, `projectKeyId` (null when it holds no such project). The server and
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
  if (kind !== WORK_ITEM_KIND || signerOf(revision.deviceId, devices, removed)?.kind !== 'Agent') {
    return null;
  }
  return projectKeyId?.toLowerCase() === revision.contentKeyId.toLowerCase() ? null : 'agent-outside-projects';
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
 * Checks a history entry, once decrypted (`body`), for the device it names (FR-HI-01, BR-46, §4.12): the entry's own
 * signature must be that device's, a device of the vault, listed or removed since (`devices`, `removed`), so an entry
 * says who made a change as a guarantee, whichever device uploaded or re-encrypted it; and an agent device changes no
 * project and no board column (§7), so its entry about one, by `kindOf` the kind of the item this device holds under the
 * entry's item id (null when it holds none), is not taken. 'unknown-device' when it names no device of the vault;
 * 'bad-signature' when its signature is not that device's; 'agent-project' for an agent device's entry about a project or
 * a column. Null otherwise, for an entry of a format this version does not read (left alone, as any record is), and for
 * any other kind.
 */
export async function checkHistoryEntry(
  revision: ItemRevision,
  kind: string,
  body: Uint8Array,
  devices: readonly AccountDevice[],
  removed: readonly RemovedSigner[],
  kindOf: (itemId: string) => Promise<string | null>,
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
  if (signer.kind === 'Agent') {
    const changed = await kindOf(entry.item);
    if (changed === PROJECT_KIND || changed === BOARD_COLUMN_KIND) {
      return 'agent-project';
    }
  }
  return null;
}
