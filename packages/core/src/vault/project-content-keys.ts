import { asc, eq } from 'drizzle-orm';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { fromBase64, sameBytes, toBase64 } from '../encoding';
import { VaultLockedError } from '../pairing/errors';
import type { SecureStorage } from '../platform/secure-storage';
import { RemoteContentKeyTakenError } from '../remotes/errors';
import type { Remote, WrappedContentKey } from '../remotes/remote';
import type { RecordStore } from '../storage/record-store';
import { contentKeyUpload } from '../storage/schema';
import type { ContentKeyRing, ContentKeySync } from '../sync/sync-engine';
import { AgentKeyStore } from './agent-keys';
import { createContentKey } from './content-keys';
import { inboxContentKey, inboxIdentity, type InboxIdentity } from './inbox-keys';
import { nextOccurrenceId } from './occurrence-ids';
import { pomodoroSettingsId } from './pomodoro-settings-id';
import { openContentKey } from './unlock-vault';
import { VaultKeyStore, type VaultKeys } from './vault-keys';

/** What refuses an agent device a project (UC-28 AF-04, the System Requirements Document §7). */
export const AGENT_CANNOT_CREATE_PROJECTS = 'An agent device cannot create projects. Use a full device.';

/** What refuses an agent device a project's new name or key (UC-29, whose only actor is the User; §7). */
export const AGENT_CANNOT_RENAME_PROJECTS = 'An agent device cannot rename projects. Use a full device.';

/** What refuses an agent device a change to a board's columns (UC-30, whose only actor is the User; §7). */
export const AGENT_CANNOT_MANAGE_COLUMNS = "An agent device cannot change a board's columns. Use a full device.";

/** What refuses an agent device the deletion of a project (UC-31 AF-05, §7). */
export const AGENT_CANNOT_DELETE_PROJECTS = 'An agent device cannot delete projects. Use a full device.';

/** What refuses an agent device the Trash, a project's restoring and permanent deletion included (UC-51, UC-52, §7). */
export const AGENT_CANNOT_USE_TRASH = 'An agent device cannot use the Trash. Use a full device.';

/** What refuses an agent device the calendar's events (UC-41, §7: the calendar is a full device's). */
export const AGENT_CANNOT_USE_CALENDAR = 'An agent device cannot use the calendar. Use a full device.';

/** What refuses an agent device Pomodoro (UC-45, §7: Pomodoro is a full device's). */
export const AGENT_CANNOT_USE_POMODORO = 'An agent device cannot use Pomodoro. Use a full device.';

/** What refuses an agent device the deletion of a work item (UC-33 with UC-50, §7). */
export const AGENT_CANNOT_DELETE_WORK_ITEMS = 'An agent device cannot delete work items. Use a full device.';

/** What refuses an agent device the deletion of a milestone (UC-65 AF-03, FR-IS-11, §7, FR-CL-12). */
export const AGENT_CANNOT_DELETE_MILESTONES = 'An agent device cannot delete milestones. Use a full device.';

/** What refuses an agent device the deletion of a view (UC-66 AF-04, FR-VW-03, §7, FR-CL-12). */
export const AGENT_CANNOT_DELETE_VIEWS = 'An agent device cannot delete views. Use a full device.';

/** What refuses an agent device the undoing of a change from the history (UC-69 AF-04, FR-HI-04, §7, FR-CL-12). */
export const AGENT_CANNOT_UNDO = 'An agent device cannot undo changes from the history. Use a full device.';

/** What refuses an agent device a task outside its projects (UC-32, §7): the Inbox too, unless it was given it. */
export const AGENT_TASKS_IN_ITS_PROJECTS = 'An agent device creates tasks in its own projects only: pick one of them.';

/**
 * What refuses an agent device a move of an issue to a project it was not given (UC-62 AF-04, §7, FR-CL-12): it holds
 * none of those, so any project it does not hold is one.
 */
export const AGENT_ISSUES_IN_ITS_PROJECTS =
  'An agent device moves issues between its own projects only: it was not given that one. Pick one of its projects.';

/**
 * What refuses an agent device a move of a task to a project it was not given (UC-33, §7, FR-CL-12): it holds none of
 * those, so any project it does not hold is one.
 */
export const AGENT_TASKS_MOVE_IN_ITS_PROJECTS =
  'An agent device moves tasks between its own projects only: it was not given that one. Pick one of its projects.';

/**
 * What refuses an agent device an edit or a deletion of a comment another device wrote (UC-64 AF-02, FR-IS-14, BR-55,
 * §7, FR-CL-12): it changes only the comments it wrote.
 */
export const AGENT_CHANGES_OWN_COMMENTS =
  'An agent device edits and deletes only the comments it wrote: another device wrote this one. Use a full device.';

/** What refuses an agent device a link to a note (UC-32, §7): it holds no notes, so it cannot read or name one. */
export const AGENT_CANNOT_LINK_NOTES = 'An agent device cannot link notes: it cannot read them. Use a full device.';

/** The projects' content keys made here and not yet stored on the remote, oldest first. */
export interface ContentKeyUploads {
  add(key: WrappedContentKey, createdAt: number): Promise<void>;
  list(): Promise<WrappedContentKey[]>;
  remove(keyId: string): Promise<void>;
  clear(): Promise<void>;
}

/** The keys waiting in the device's records (`content_key_upload`). */
export class RecordStoreContentKeyUploads implements ContentKeyUploads {
  constructor(private readonly store: RecordStore) {}

  async add(key: WrappedContentKey, createdAt: number): Promise<void> {
    await this.store.db
      .insert(contentKeyUpload)
      .values({ keyId: key.keyId, kind: key.kind, wrappedKey: toBase64(key.wrappedKey), createdAt })
      .onConflictDoNothing();
  }

  async list(): Promise<WrappedContentKey[]> {
    const rows = await this.store.db
      .select()
      .from(contentKeyUpload)
      .orderBy(asc(contentKeyUpload.createdAt), asc(contentKeyUpload.keyId));
    return rows.map((row) => ({ keyId: row.keyId, kind: 'Project', wrappedKey: fromBase64(row.wrappedKey) }));
  }

  async remove(keyId: string): Promise<void> {
    await this.store.db.delete(contentKeyUpload).where(eq(contentKeyUpload.keyId, keyId));
  }

  async clear(): Promise<void> {
    await this.store.db.delete(contentKeyUpload);
  }
}

export interface ProjectContentKeysOptions {
  storage: () => Promise<SecureStorage>;
  uploads: () => Promise<ContentKeyUploads>;
  now?: () => number;
}

/**
 * The projects' content keys of a full device (FR-VK-15): a new project's key, made here and kept in secure storage, then
 * stored on the remote, wrapped by the vault key, before the project's items, so the account's other full devices can
 * open them (UC-28 step 3); and the keys made on those devices, read from the remote when an item names one this device
 * lacks. A project created offline keeps its key waiting with its items (NFR-14). An agent device makes none (AF-04).
 *
 * Every change to the keys in secure storage goes through one queue, read again inside it, so a key made while others are
 * read from the remote is never lost.
 */
export class ProjectContentKeys implements ContentKeySync {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;

  constructor(private readonly options: ProjectContentKeysOptions) {
    this.now = options.now ?? Date.now;
  }

  /**
   * Makes the key of the project `projectId` and queues it for the remote; answers its identifier. AgentDeviceRefusedError
   * on an agent device, VaultLockedError on a device without the vault's keys.
   */
  create(projectId: string): Promise<string> {
    return this.serialized(async () => {
      const storage = await this.options.storage();
      const vault = await this.vaultKeys(storage);
      const made = await createContentKey(vault.vaultKey, 'Project');
      await new VaultKeyStore(storage).save({
        ...vault,
        contentKeys: new Map([...vault.contentKeys, [made.keyId, made.key]]),
        projectKeys: new Map([...vault.projectKeys, [projectId, made.keyId]]),
      });
      await (await this.options.uploads()).add(made.wrapped, this.now());
      return made.keyId;
    });
  }

  /**
   * Refuses a device that is not an unlocked full device, which alone changes a project's record (§7):
   * AgentDeviceRefusedError saying `refusal` on an agent device, VaultLockedError on a device without the vault's keys.
   */
  async requireFullDevice(refusal: string): Promise<void> {
    await this.vaultKeys(await this.options.storage(), refusal);
  }

  /**
   * The item identifier of the occurrence that follows the repeating task `completedId` (UC-36 AF-01), derived under the
   * content key `contentKeyId` it is encrypted with (occurrence-ids.ts): the same on every device holding that key, a
   * full device's or an agent device's of the project. Null when this device does not hold the key; VaultLockedError
   * on a device holding no keys.
   */
  async nextOccurrenceId(contentKeyId: string, completedId: string): Promise<string | null> {
    const storage = await this.options.storage();
    const keys = (await new VaultKeyStore(storage).load()) ?? (await new AgentKeyStore(storage).load());
    if (keys === null) {
      throw new VaultLockedError();
    }
    const key = keys.contentKeys.get(contentKeyId);
    return key === undefined ? null : nextOccurrenceId(key, completedId);
  }

  /**
   * The Inbox's identifiers (FR-PJ-03), its key held on this device and, the first time, queued for the remote: the key
   * every full device derives from the vault key (inbox-keys.ts). Null on a device without the vault's keys, an agent
   * device's included: only a full device makes the Inbox.
   */
  inbox(): Promise<InboxIdentity | null> {
    return this.serialized(async () => {
      const storage = await this.options.storage();
      const store = new VaultKeyStore(storage);
      const vault = await store.load();
      if (vault === null) {
        return null;
      }
      const identity = await inboxIdentity(vault.vaultKey);
      if (!vault.contentKeys.has(identity.keyId)) {
        const made = await inboxContentKey(vault.vaultKey);
        await store.save({
          ...vault,
          contentKeys: new Map([...vault.contentKeys, [made.keyId, made.key]]),
          projectKeys: new Map([...vault.projectKeys, [identity.projectId, made.keyId]]),
        });
        await (await this.options.uploads()).add(made.wrapped, this.now());
      }
      return identity;
    });
  }

  /**
   * The item identifier of the vault's Pomodoro settings (UC-49, FR-PO-09), derived from the personal content key that
   * encrypts it (pomodoro-settings-id.ts): the same on every full device, so two devices making the record at once make
   * one. AgentDeviceRefusedError on an agent device (§7: Pomodoro is a full device's); VaultLockedError on a device
   * without the vault's keys.
   */
  async pomodoroSettingsId(): Promise<string> {
    const vault = await this.vaultKeys(await this.options.storage(), AGENT_CANNOT_USE_POMODORO);
    const personal = vault.contentKeys.get(vault.personalKeyId);
    if (personal === undefined) {
      throw new VaultLockedError();
    }
    return pomodoroSettingsId(personal);
  }

  /**
   * Stores the keys waiting on `remote`, oldest first; each stops waiting once stored. A key the remote holds already
   * under another wrapping, as the Inbox's is when two devices made it, stops waiting once the remote's opens to the same
   * key. Fails as the remote does, RemoteContentKeyTakenError when another key holds the identifier.
   */
  async push(remote: Remote): Promise<void> {
    const uploads = await this.options.uploads();
    for (const key of await uploads.list()) {
      try {
        await remote.putContentKey(key);
      } catch (error) {
        if (!(error instanceof RemoteContentKeyTakenError) || !(await this.heldAlready(remote, key))) {
          throw error;
        }
      }
      await uploads.remove(key.keyId);
    }
  }

  /** Whether the key `remote` holds under `waiting`'s identifier is the one this device holds under it. */
  private async heldAlready(remote: Remote, waiting: WrappedContentKey): Promise<boolean> {
    const vault = await new VaultKeyStore(await this.options.storage()).load();
    const mine = vault?.contentKeys.get(waiting.keyId);
    const theirs = (await remote.listContentKeys()).find(
      (key) => key.keyId === waiting.keyId && key.kind === waiting.kind,
    );
    if (vault === null || mine === undefined || theirs === undefined) {
      return false;
    }
    const opened = await openContentKey(vault.vaultKey, theirs).catch(() => null);
    return opened !== null && sameBytes(opened, mine);
  }

  /**
   * Adds the keys on `remote` this device lacks, opened with the vault key, to those it holds; answers its keys now. A key
   * the vault key does not open is left out: the items it encrypts stay rejected. Null without the vault's keys (an agent
   * device's keys come with its pairing, FR-VK-21).
   */
  pull(remote: Remote): Promise<ContentKeyRing | null> {
    return this.serialized(async () => {
      const storage = await this.options.storage();
      const store = new VaultKeyStore(storage);
      const vault = await store.load();
      if (vault === null) {
        return null;
      }
      const contentKeys = new Map(vault.contentKeys);
      for (const wrapped of await remote.listContentKeys()) {
        if (contentKeys.has(wrapped.keyId)) {
          continue;
        }
        const key = await openContentKey(vault.vaultKey, wrapped).catch(() => null);
        if (key !== null) {
          contentKeys.set(wrapped.keyId, key);
        }
      }
      if (contentKeys.size !== vault.contentKeys.size) {
        await store.save({ ...vault, contentKeys });
      }
      return { keys: contentKeys, personalKeyId: vault.personalKeyId };
    });
  }

  /** Forgets the keys waiting: signing out takes the vault's keys, and the items they encrypt, with it. */
  async clear(): Promise<void> {
    await (await this.options.uploads()).clear();
  }

  private async vaultKeys(storage: SecureStorage, refusal = AGENT_CANNOT_CREATE_PROJECTS): Promise<VaultKeys> {
    const vault = await new VaultKeyStore(storage).load();
    if (vault !== null) {
      return vault;
    }
    if ((await new AgentKeyStore(storage).load()) !== null) {
      throw new AgentDeviceRefusedError(refusal);
    }
    throw new VaultLockedError();
  }

  private serialized<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work);
    this.chain = next.catch(() => undefined);
    return next;
  }
}
