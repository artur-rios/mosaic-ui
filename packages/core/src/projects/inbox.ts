import type { ItemChangeInput } from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import type { InboxIdentity } from '../vault/inbox-keys';
import { INBOX_KEY, INBOX_NAME } from './project-names';
import {
  BOARD_COLUMN_KIND,
  PROJECT_KIND,
  readProjectRecord,
  VIEW_KIND,
  writeBoardColumnRecord,
  writeProjectRecord,
  writeViewRecord,
} from './project-records';
import { NEW_PROJECT_COLUMNS, NEW_PROJECT_VIEW } from './projects';

// Every device writes the Inbox's records alike, to the field and its time: the time 0, before any change a User makes,
// so two devices making it at once upload the same records, and a change made since, on any device, wins its merge.
const MADE_AT = 0;

/**
 * Whether the device holds a project marked as the Inbox, whatever its identifier: the vault key it was derived from is
 * replaced when a full device is removed (FR-VK-20), and the Inbox keeps the items it has.
 */
async function holdsAnInbox(items: { ofKind(kind: string): Promise<LocalItem[]> }): Promise<boolean> {
  return (await items.ofKind(PROJECT_KIND)).some((item) => readProjectRecord(item.body)?.inbox === true);
}

export interface VaultInboxOptions {
  /** The Inbox's identifiers, its key held and queued: ProjectContentKeys.inbox; null on an agent or locked device. */
  keys: { inbox(): Promise<InboxIdentity | null> };
  items: () => Promise<{ get(itemId: string): Promise<LocalItem | null>; ofKind(kind: string): Promise<LocalItem[]> }>;
  sync: { save(change: ItemChangeInput): Promise<LocalItem> };
}

/**
 * The vault's one Inbox (FR-PJ-03): a normal project named Inbox, with the columns *To do*, *Doing* and *Done*
 * (FR-PJ-04) and a *Board* view (FR-VW-02), encrypted with a project content key of its own. A full device makes it when
 * it creates the vault, and when it unlocks a vault made before the Inbox existed; an agent device never does.
 *
 * Its items' identifiers and its key are derived from the vault key (inbox-keys.ts), so devices making it at once, online
 * or not, make the same items, which merge into one, and the same key: the vault never holds two Inboxes. A device that
 * holds the Inbox's project, made here or synced, makes nothing more: the Inbox's columns and view are then the User's to
 * change, and are not made again. Nor does one holding a project marked as the Inbox under other identifiers, as once
 * the vault key is replaced (FR-VK-20): a device makes the Inbox after reading the vault, so it finds that one.
 */
export class VaultInbox {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: VaultInboxOptions) {}

  /** Makes the Inbox when this full device does not hold it; answers whether it made it. */
  ensure(): Promise<boolean> {
    const next = this.chain.then(
      () => this.ensureNow(),
      () => this.ensureNow(),
    );
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async ensureNow(): Promise<boolean> {
    const items = await this.options.items();
    // Looked for first, so a device holding the Inbox under the identifiers of a vault key since replaced (UC-59) makes
    // no key from the new one.
    if (await holdsAnInbox(items)) {
      return false;
    }
    const identity = await this.options.keys.inbox();
    if (identity === null) {
      return false;
    }
    if ((await items.get(identity.projectId)) !== null) {
      return false;
    }
    const { projectId, keyId: contentKeyId } = identity;
    const save = async (itemId: string, kind: string, body: Uint8Array) => {
      // Made before, when an earlier try stopped short of the project: kept as it is.
      if ((await items.get(itemId)) === null) {
        await this.options.sync.save({ itemId, kind, name: kind, body, contentKeyId });
      }
    };
    for (const [position, name] of NEW_PROJECT_COLUMNS.Normal.entries()) {
      const columnId = identity.columnIds[position];
      if (columnId !== undefined) {
        await save(
          columnId,
          BOARD_COLUMN_KIND,
          writeBoardColumnRecord({ project: projectId, name, position }, MADE_AT),
        );
      }
    }
    await save(
      identity.viewId,
      VIEW_KIND,
      writeViewRecord(
        {
          project: projectId,
          name: NEW_PROJECT_VIEW,
          type: 'Board',
          position: 0,
          filters: null,
          sorting: null,
          grouping: null,
          columns: null,
        },
        MADE_AT,
      ),
    );
    // The project last: a project listed has its board.
    await save(
      projectId,
      PROJECT_KIND,
      writeProjectRecord(
        { kind: 'Normal', name: INBOX_NAME, key: INBOX_KEY, contentKeyId, inbox: true, createdAt: MADE_AT },
        MADE_AT,
      ),
    );
    return true;
  }
}
