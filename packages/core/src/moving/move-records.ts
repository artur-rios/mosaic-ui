import { eq } from 'drizzle-orm';

import type { VaultDeletion, VaultDeletionMark } from '../sync/sync-engine';
import type { RecordStore } from '../storage/record-store';
import { appSetting, moveUpload } from '../storage/schema';
import type { VaultEnvelope, VaultMove, VaultMoveKind } from '../remotes/remote';
import type { RemoteHome } from '../remotes/remote-home';
import { fromBase64, toBase64 } from '../encoding';

// What a device keeps of a move of the vault (UC-55) in its records: the move under way, so an interrupted one resumes at
// the next start (AF-02), what it uploaded so far, and, on the other devices, where the vault went once a sync found it
// moved (step 5). No key and no content is in them.

const MOVE_KEY = 'mosaic.move';
const MOVED_KEY = 'mosaic.vault-moved';
const DELETED_KEY = 'mosaic.vault-deleted';

/**
 * Where a move goes: a Mosaic server at its address, a folder at its path (UC-56), Dropbox (UC-57), or this device alone
 * (AF-05).
 */
export type MoveDestination = RemoteHome | { kind: 'device' };

/** A move under way on this device. */
export interface MoveUnderWay {
  destination: MoveDestination;
  /** Where the vault was: this device alone, or its home before the move. */
  source: { kind: 'device' } | RemoteHome;
  /**
   * The passphrase envelope's wrapped key this device made for the vault there (a device-only vault's move): the vault
   * it finds there on resuming is its own when it holds it. Absent for a server's vault, whose envelopes it copied.
   */
  madeEnvelope?: string;
  startedAt: number;
}

async function read(store: RecordStore, key: string): Promise<string | null> {
  const [row] = await store.db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.key, key));
  return row?.value ?? null;
}

async function write(store: RecordStore, key: string, value: string | null): Promise<void> {
  if (value === null) {
    await store.db.delete(appSetting).where(eq(appSetting.key, key));
    return;
  }
  await store.db
    .insert(appSetting)
    .values({ key, value })
    .onConflictDoUpdate({ target: appSetting.key, set: { value } });
}

/** The move under way and its uploads, in the device's records. */
export class MoveRecords {
  constructor(private readonly store: RecordStore) {}

  async load(): Promise<MoveUnderWay | null> {
    const text = await read(this.store, MOVE_KEY);
    if (text === null) {
      return null;
    }
    try {
      const move = JSON.parse(text) as { format?: unknown } & MoveUnderWay;
      return move.format === 1 ? move : null;
    } catch {
      return null;
    }
  }

  async save(move: MoveUnderWay): Promise<void> {
    await write(this.store, MOVE_KEY, JSON.stringify({ format: 1, ...move }));
  }

  /** The uploads so far: each item's revision there and the hash of what went. */
  async uploads(): Promise<Map<string, { revision: string; hash: string }>> {
    const rows = await this.store.db.select().from(moveUpload);
    return new Map(rows.map((row) => [row.itemId, { revision: row.revision, hash: row.hash }]));
  }

  async uploaded(itemId: string, revision: string, hash: string): Promise<void> {
    await this.store.db
      .insert(moveUpload)
      .values({ itemId, revision, hash })
      .onConflictDoUpdate({ target: moveUpload.itemId, set: { revision, hash } });
  }

  /** Forgets the move and its uploads: it ended, or was cancelled. */
  async clear(): Promise<void> {
    await this.store.db.delete(moveUpload);
    await write(this.store, MOVE_KEY, null);
  }
}

/** The envelope's wrapped key as the records keep it. */
export function envelopeMark(envelope: VaultEnvelope): string {
  return toBase64(envelope.wrappedKey);
}

/** Where the vault went, as this device found it (UC-55 step 5), until it joins there or keeps a copy (AF-05). */
export class MovedVaultRecord {
  constructor(private readonly store: RecordStore) {}

  async load(): Promise<VaultMove | null> {
    const text = await read(this.store, MOVED_KEY);
    if (text === null) {
      return null;
    }
    try {
      const moved = JSON.parse(text) as {
        kind: VaultMoveKind;
        address: string | null;
        movedAt: string;
        deviceId: string;
        deviceName: string;
      };
      return { ...moved, movedAt: new Date(moved.movedAt) };
    } catch {
      return null;
    }
  }

  async save(move: VaultMove): Promise<void> {
    await write(this.store, MOVED_KEY, JSON.stringify({ ...move, movedAt: move.movedAt.toISOString() }));
  }

  async clear(): Promise<void> {
    await write(this.store, MOVED_KEY, null);
  }
}

/**
 * That the server deleted the vault after its subscription ended (UC-76 step 3), as this device found it, in its records:
 * the sync engine's mark, kept across restarts until the vault is uploaded again.
 */
export class DeletedVaultRecord implements VaultDeletionMark {
  constructor(private readonly store: RecordStore) {}

  async load(): Promise<VaultDeletion | null> {
    const text = await read(this.store, DELETED_KEY);
    if (text === null) {
      return null;
    }
    try {
      const { deletedAt } = JSON.parse(text) as { deletedAt: string | null };
      const date = deletedAt === null ? null : new Date(deletedAt);
      return { deletedAt: date === null || Number.isNaN(date.getTime()) ? null : date };
    } catch {
      return { deletedAt: null };
    }
  }

  async save(deletion: VaultDeletion | null): Promise<void> {
    await write(
      this.store,
      DELETED_KEY,
      deletion === null ? null : JSON.stringify({ deletedAt: deletion.deletedAt?.toISOString() ?? null }),
    );
  }
}

/** Whether `wrappedKey`, in base64, is the one `mark` kept. */
export function sameMark(mark: string, envelope: VaultEnvelope): boolean {
  const kept = fromBase64(mark);
  return kept.length === envelope.wrappedKey.length && kept.every((byte, at) => byte === envelope.wrappedKey[at]);
}
