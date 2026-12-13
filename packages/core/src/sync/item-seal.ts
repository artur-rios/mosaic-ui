import type { ItemUpload } from '../remotes/remote';
import { encryptItem, type ItemPlaintext } from './item-envelope';
import { signRevision } from './revision-signature';
import type { LocalItem } from './sync-items';

// How an item leaves the device for a remote (UC-15 step 2): encrypted with its content key, then signed by the
// device on the revision it is based on. The sync engine uploads every change this way, and moving the vault to another
// remote (UC-55 step 3) uploads every item the same way to the new one.

/** This device as an upload names it: its identifier on the remote and its Ed25519 secret key (FR-SY-20). */
export interface UploadingDevice {
  id: string;
  signingPrivateKey: Uint8Array;
}

/** What an item's revision carries, encrypted: its kind, name and body, and when its content last changed (UC-38). */
export function plaintextOf(item: LocalItem): ItemPlaintext {
  return {
    kind: item.kind,
    name: item.name,
    body: item.body,
    ...(item.overruledDeletion === true ? { overruledDeletion: true } : {}),
    ...(item.revisedAt === undefined ? {} : { changedAt: item.revisedAt.getTime() }),
  };
}

/**
 * `item` as an upload on `baseRevision` (null for the remote's first revision of it): encrypted with `key`, its content
 * key, and signed by `device`, which the upload names.
 */
export async function sealUpload(
  key: Uint8Array,
  device: UploadingDevice,
  item: LocalItem,
  baseRevision: string | null,
): Promise<ItemUpload> {
  const content = await encryptItem(key, item.itemId, item.contentKeyId, plaintextOf(item));
  const signed = {
    itemId: item.itemId,
    baseRevision,
    contentKeyId: item.contentKeyId,
    trashedAt: item.trashedAt,
    content,
  };
  const signature = await signRevision(device.signingPrivateKey, signed);
  return { ...signed, deviceId: device.id, signature };
}
