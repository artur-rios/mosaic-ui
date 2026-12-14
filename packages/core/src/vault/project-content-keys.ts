import { asc, eq } from 'drizzle-orm';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { fromBase64, sameBytes, toBase64 } from '../encoding';
import { VaultLockedError } from '../pairing/errors';
import type { SecureStorage } from '../platform/secure-storage';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { KeyReplacementHeldError, RemoteContentKeyTakenError } from '../remotes/errors';
import type { Remote, WrappedContentKey } from '../remotes/remote';
import type { RecordStore } from '../storage/record-store';
import { contentKeyUpload } from '../storage/schema';
import type { ContentKeyRing, ContentKeySync } from '../sync/sync-engine';
import { AgentKeyStore } from './agent-keys';
import { createContentKey } from './content-keys';
import { inboxContentKey, inboxIdentity, type InboxIdentity } from './inbox-keys';
import { nextOccurrenceId } from './occurrence-ids';
import { pomodoroSettingsId } from './pomodoro-settings-id';
import { openSealedKey } from './sealed-keys';
import { openContentKey } from './unlock-vault';
import { wrapContentKey } from './vault-crypto';
import { latestKeyOf, VaultKeyStore, type VaultKeys } from './vault-keys';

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
/**
 * What refuses an agent device a project it was not given, named anywhere (UC-70 AF-04, FR-CL-12): it holds its own
 * projects only, so it cannot know whether the project exists, and says nothing of it.
 */
export const AGENT_NOT_ITS_PROJECT =
  "That project is not one of this agent device's projects: an agent device works in its own projects only. `mosaic project list` lists them.";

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
    const vault = await new VaultKeyStore(await this.options.storage()).load();
    for (const queued of await uploads.list()) {
      // Wrapped again by the vault key held now (UC-59): one made before a key replacement reached this device goes up
      // under the new vault key, never under the one a removed device holds.
      const raw = vault?.contentKeys.get(queued.keyId);
      const key =
        vault === null || raw === undefined
          ? queued
          : { ...queued, wrappedKey: await wrapContentKey(vault.vaultKey, queued.keyId, queued.kind, raw) };
      try {
        await remote.putContentKey(key);
      } catch (error) {
        if (error instanceof KeyReplacementHeldError) {
          // Another device is replacing the keys (UC-59): the key waits, and goes up once it is done.
          return;
        }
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
      const held = await store.load();
      if (held === null) {
        return this.pullSealed(remote, storage);
      }
      let vault = held;
      const listed = await remote.listContentKeys();
      const contentKeys = new Map(vault.contentKeys);
      const unopened: WrappedContentKey[] = [];
      for (const wrapped of listed) {
        if (contentKeys.has(wrapped.keyId)) {
          continue;
        }
        const key = await openContentKey(vault.vaultKey, wrapped).catch(() => null);
        if (key === null) {
          unopened.push(wrapped);
        } else {
          contentKeys.set(wrapped.keyId, key);
        }
      }
      // A key the vault key held here does not open may be wrapped by a newer one (UC-59 step 6): another device replaced
      // the vault key and sealed the new one to this device. It is taken only when it opens the remote's keys.
      const newer = unopened.length === 0 ? null : await this.newerVaultKey(remote, storage, vault, unopened);
      if (newer !== null) {
        vault = { ...vault, vaultKey: newer.vaultKey, vaultKeyVersion: newer.version };
        for (const wrapped of unopened) {
          const key = await openContentKey(vault.vaultKey, wrapped).catch(() => null);
          if (key !== null) {
            contentKeys.set(wrapped.keyId, key);
          }
        }
      }
      // What a key replacement replaced (UC-59): each successor this device holds, and a replaced key the remote no
      // longer lists, retired, forgotten here.
      const successors = new Map(vault.successors ?? []);
      for (const key of listed) {
        if (key.replaces !== undefined && contentKeys.has(key.keyId)) {
          successors.set(key.replaces, key.keyId);
        }
      }
      for (const [replaced] of successors) {
        if (!listed.some((key) => key.keyId === replaced)) {
          contentKeys.delete(replaced);
        }
      }
      const personalKeyId = contentKeys.has(latestKeyOf(vault.personalKeyId, successors))
        ? latestKeyOf(vault.personalKeyId, successors)
        : vault.personalKeyId;
      const next: VaultKeys = {
        ...vault,
        personalKeyId,
        contentKeys,
        projectKeys: new Map(
          [...vault.projectKeys].map(([project, keyId]) => [project, latestKeyOf(keyId, successors)]),
        ),
        successors,
      };
      if (!contentKeys.has(personalKeyId)) {
        return {
          keys: vault.contentKeys,
          personalKeyId: vault.personalKeyId,
          successors: vault.successors ?? new Map(),
        };
      }
      if (changed(held, next)) {
        await store.save(next);
      }
      return { keys: contentKeys, personalKeyId, successors };
    });
  }

  /**
   * The vault key sealed to this device by a key replacement (UC-59 step 6), when it is of a newer version than the one
   * held and opens one of `unopened`; null otherwise.
   */
  private async newerVaultKey(
    remote: Remote,
    storage: SecureStorage,
    vault: VaultKeys,
    unopened: readonly WrappedContentKey[],
  ): Promise<{ vaultKey: Uint8Array; version: number } | null> {
    const sealed = await remote.sealedKeys();
    if (sealed.vaultKey === null || sealed.vaultKeyVersion <= (vault.vaultKeyVersion ?? 1)) {
      return null;
    }
    const device = await loadOrCreateDeviceKeys(storage);
    const vaultKey = await openSealedKey(
      sealed.vaultKey,
      { kind: 'VaultKey' },
      { publicKey: device.encryptionPublicKey, privateKey: device.encryptionPrivateKey },
    ).catch(() => null);
    if (vaultKey === null) {
      return null;
    }
    for (const wrapped of unopened) {
      if ((await openContentKey(vaultKey, wrapped).catch(() => null)) !== null) {
        return { vaultKey, version: sealed.vaultKeyVersion };
      }
    }
    return null;
  }

  /**
   * An agent device's keys (UC-59 step 6, UC-60): the keys sealed to it it lacks, added to those it holds, and the keys of
   * the projects taken from it forgotten; answers its keys now. A key sealed to it that replaces none it holds is a
   * project it was given: its feed is read whole again (`catchingUp`). A key it holds is lost only when the remote no
   * longer names it among its projects and it holds no successor of it: a key a replacement replaced stays while its
   * successor is held, and the changes under it go up under the successor. Everything changes in one save. Null on a
   * device holding no keys.
   */
  private async pullSealed(remote: Remote, storage: SecureStorage): Promise<ContentKeyRing | null> {
    const store = new AgentKeyStore(storage);
    const agent = await store.load();
    if (agent === null) {
      return null;
    }
    const contentKeys = new Map(agent.contentKeys);
    const successors = new Map(agent.successors ?? []);
    let catchingUp = agent.catchingUp === true;
    const sealed = await remote.sealedKeys();
    const device = await loadOrCreateDeviceKeys(storage);
    // Every key sealed to this device is one of its projects' (UC-59 step 3): a successor of a key it holds, or of one
    // retired since, when it missed a replacement while offline (its seal names no key it holds any more); or the key of
    // a project it was given (UC-60).
    for (const key of sealed.contentKeys) {
      if (contentKeys.has(key.keyId)) {
        continue;
      }
      const opened = await openSealedKey(
        key.sealedKey,
        { kind: 'ContentKey', keyId: key.keyId, contentKeyKind: key.kind },
        { publicKey: device.encryptionPublicKey, privateKey: device.encryptionPrivateKey },
      ).catch(() => null);
      if (opened !== null) {
        contentKeys.set(key.keyId, opened);
        if (key.replaces !== null && agent.contentKeys.has(key.replaces)) {
          successors.set(key.replaces, key.keyId);
        } else {
          catchingUp = true;
          if (key.replaces !== null) {
            successors.set(key.replaces, key.keyId);
          }
        }
      }
    }
    // A project given back before its items were dropped is held again: its key, sealed anew, is no longer lost.
    const lost = new Set((agent.lost ?? []).filter((keyId) => !contentKeys.has(keyId)));
    if (sealed.projects !== undefined) {
      for (const keyId of lostKeys(contentKeys, successors, new Set(sealed.projects))) {
        lost.add(keyId);
      }
    }
    // Never every key: a device with none left is no longer one of the vault's, which its session says (UC-14).
    const kept = new Map([...contentKeys].filter(([keyId]) => !lost.has(keyId)));
    if (kept.size === 0) {
      return { keys: contentKeys, personalKeyId: null, successors, ...(catchingUp ? { catchingUp } : {}) };
    }
    for (const keyId of lost) {
      successors.delete(keyId);
    }
    const next = {
      contentKeys: kept,
      successors,
      ...(catchingUp ? { catchingUp } : {}),
      ...(lost.size === 0 ? {} : { lost: [...lost].sort() }),
    };
    if (
      kept.size !== agent.contentKeys.size ||
      [...kept.keys()].some((keyId) => !agent.contentKeys.has(keyId)) ||
      catchingUp !== (agent.catchingUp === true) ||
      lost.size !== (agent.lost?.length ?? 0)
    ) {
      await store.save(next);
    }
    return {
      keys: kept,
      personalKeyId: null,
      successors,
      ...(catchingUp ? { catchingUp } : {}),
      ...(lost.size === 0 ? {} : { lost: [...lost].sort() }),
    };
  }

  /** An agent device read its feed whole after it was given a project (UC-60): the mark goes, its keys staying. */
  caughtUp(): Promise<void> {
    return this.serialized(async () => {
      const store = new AgentKeyStore(await this.options.storage());
      const agent = await store.load();
      if (agent?.catchingUp === true) {
        await store.save({ ...agent, catchingUp: false });
      }
    });
  }

  /** An agent device dropped the items under `keyIds`, of projects taken from it (UC-60): they are no longer named. */
  forgetLost(keyIds: readonly string[]): Promise<void> {
    return this.serialized(async () => {
      const store = new AgentKeyStore(await this.options.storage());
      const agent = await store.load();
      if (agent?.lost === undefined) {
        return;
      }
      await store.save({ ...agent, lost: agent.lost.filter((keyId) => !keyIds.includes(keyId)) });
    });
  }

  /**
   * Changes the vault's keys this full device holds with `change`, in the one queue every change to them goes through, so
   * a key replacement (UC-59) and a key read from the remote meanwhile both stay; answers the keys now. VaultLockedError
   * on a device without the vault's keys.
   */
  updateVaultKeys(change: (vault: VaultKeys) => VaultKeys | Promise<VaultKeys>): Promise<VaultKeys> {
    return this.serialized(async () => {
      const store = new VaultKeyStore(await this.options.storage());
      const vault = await store.load();
      if (vault === null) {
        throw new VaultLockedError();
      }
      const next = await change(vault);
      await store.save(next);
      return next;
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

/**
 * The keys of `held` an agent device lost (UC-60 step 5): neither among `projects`, the remote's, nor replaced by a key it
 * keeps, a successor's successors followed.
 */
export function lostKeys(
  held: ReadonlyMap<string, Uint8Array>,
  successors: ReadonlyMap<string, string>,
  projects: ReadonlySet<string>,
): string[] {
  const lost = new Set<string>();
  for (let more = true; more;) {
    more = false;
    for (const keyId of held.keys()) {
      if (lost.has(keyId) || projects.has(keyId)) {
        continue;
      }
      const next = successors.get(keyId);
      if (next !== undefined && held.has(next) && !lost.has(next)) {
        continue;
      }
      lost.add(keyId);
      more = true;
    }
  }
  return [...lost].sort();
}

/** Whether `next` holds other keys than `held`: a key added or forgotten, a successor, or a new vault key. */
function changed(held: VaultKeys, next: VaultKeys): boolean {
  return (
    held.contentKeys.size !== next.contentKeys.size ||
    [...next.contentKeys.keys()].some((id) => !held.contentKeys.has(id)) ||
    (held.successors?.size ?? 0) !== (next.successors?.size ?? 0) ||
    held.personalKeyId !== next.personalKeyId ||
    !sameBytes(held.vaultKey, next.vaultKey)
  );
}
