import type { AccountDevice } from '../devices/devices';
import type { ItemRevision } from '../remotes/remote';
import { verifyRevision } from './revision-signature';

/**
 * Why a downloaded revision is rejected (UC-15 AF-08, FR-SY-21): its signer is not a device of the vault (a removed
 * device included), its signature is missing or not its signer's, or its signer is an agent device that changed an item
 * outside its projects or deleted one (FR-SY-22, System Requirements Document §7).
 */
export type RevisionRejection = 'unknown-device' | 'bad-signature' | 'agent-outside-projects' | 'agent-deletion';

/**
 * Checks a downloaded `revision` against the vault's `devices` (the remote's device list) before it is applied: null
 * when it may be, or why not. `previouslyTrashed` is whether the device's own copy of the item was in the Trash, null
 * when it has none; an agent device that changes that is deleting or restoring, which it may not.
 *
 * An agent device's projects are what the list says; when the list hides them (an agent device asking about another),
 * only its signature is checked, the server having already held it to its projects.
 */
export async function checkRevision(
  revision: ItemRevision,
  devices: readonly AccountDevice[],
  previouslyTrashed: boolean | null,
): Promise<RevisionRejection | null> {
  const signer = devices.find((device) => device.id.toLowerCase() === revision.deviceId.toLowerCase());
  if (signer === undefined) {
    return 'unknown-device';
  }
  if (!(await verifyRevision(signer.signingPublicKey, revision, revision.signature))) {
    return 'bad-signature';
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
