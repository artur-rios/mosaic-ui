import { AgentDeviceRefusedError } from '../accounts/errors';
import { SERVER_MESSAGES } from '../accounts/server-messages';
import { MosaicError } from '../errors';
import { VaultLockedError } from '../pairing/errors';
import type { SecureStorage } from '../platform/secure-storage';
import { KeyReplacementHeldError, RemoteUnavailableError } from '../remotes/errors';
import type { KeyReplacementClaim, ProjectSeal, Remote } from '../remotes/remote';
import { AgentKeyStore } from '../vault/agent-keys';
import {
  KeyReplacementPausedError,
  type KeyReplacementProgress,
  type KeyReplacementResult,
} from '../vault/replace-keys';
import { sealKey } from '../vault/sealed-keys';
import { latestKeyOf, VaultKeyStore, type VaultKeys } from '../vault/vault-keys';
import { currentDevice, type AccountDevice } from './devices';
import {
  AgentLastProjectError,
  DeviceNotFoundError,
  FullDeviceHasNoProjectsError,
  ProjectKeyReplacedError,
} from './errors';

/** What to change of an agent device's projects (UC-60 step 1): the projects to give it and to take from it, by key. */
export interface AgentProjectChange {
  /** The content keys of the projects to give it, any key of each project's: its current one is sealed. */
  add?: readonly string[];
  /** The content keys of the projects to take from it. */
  remove?: readonly string[];
}

/** Where a change is (UC-60 step 4's "n of m"): the removal under way, and its key replacement's step. */
export interface AgentProjectsProgress {
  /** The removal under way, from 1. */
  removal: number;
  removals: number;
  keyId: string;
  step: KeyReplacementProgress | null;
}

/**
 * What became of the key of a project taken away (step 4): replaced at once; deferred, resuming at the next run (UC-59
 * AF-01, AF-04); held by another device replacing the keys, which replaces it too; or waiting for the vault key's
 * replacement, which needs the passphrase.
 */
export type AgentProjectReplacement = 'replaced' | 'deferred' | 'held' | 'passphrase-needed';

export interface AgentProjectsResult {
  deviceId: string;
  /** The projects given, by their current keys. */
  added: string[];
  /** The projects taken, by the keys taken. */
  removed: string[];
  replacements: { keyId: string; state: AgentProjectReplacement }[];
  /**
   * The projects not taken because the change stopped midway (the remote went unreachable, or another device began
   * replacing the keys): what was done stays done. Absent when it finished.
   */
  left?: { keyIds: string[]; reason: 'offline' | 'held'; claim?: KeyReplacementClaim };
}

/** What replaces a project's key once it is taken away (UC-59's KeyReplacer). */
export interface ProjectKeyReplacement {
  replaceContentKeys(
    keyIds: readonly string[],
    onProgress?: (progress: KeyReplacementProgress) => void,
  ): Promise<KeyReplacementResult>;
}

export interface AgentProjectsOptions {
  remote: () => Remote;
  storage: () => Promise<SecureStorage>;
  replacement: ProjectKeyReplacement;
}

/** A project as an agent device's list names it (UC-60 step 1): its key, and its name when this device knows it. */
export interface NamedProject {
  keyId: string;
  projectId: string | null;
  name: string | null;
}

/**
 * The projects `keyIds` name, an agent device's, by name (UC-60 step 1): each project once, though the device may hold a
 * key and its successor during a key replacement; a key no project of `projects` has, with no name.
 */
export function namedProjects(
  keyIds: readonly string[],
  projects: readonly { id: string; name: string; contentKeyId: string }[],
  successors?: ReadonlyMap<string, string>,
): NamedProject[] {
  const named: NamedProject[] = [];
  for (const keyId of keyIds) {
    const latest = latestKeyOf(keyId, successors);
    const project = projects.find(
      (each) => each.contentKeyId === latest || latestKeyOf(each.contentKeyId, successors) === latest,
    );
    if (project !== undefined && named.some((each) => each.projectId === project.id)) {
      continue;
    }
    named.push({ keyId: latest, projectId: project?.id ?? null, name: project?.name ?? null });
  }
  return named.sort((a, b) => (a.name ?? '￿').localeCompare(b.name ?? '￿') || a.keyId.localeCompare(b.keyId));
}

/**
 * Changing an agent device's projects (UC-60, FR-DV-06), the same in the app and in the CLI, from an unlocked full device
 * (FR-CL-12 refuses an agent device, before the remote is reached, and the remote again). The projects given are added
 * first, their keys sealed to the agent device alone; then each project taken goes, its key due, and is replaced at once,
 * one after another, sealed only to the devices that keep it (step 4). Taking an agent device's last project is refused
 * before anything changes (AF-01): removing the device is offered instead.
 */
export class AgentProjects {
  constructor(private readonly options: AgentProjectsOptions) {}

  async change(
    deviceId: string,
    change: AgentProjectChange,
    onProgress?: (progress: AgentProjectsProgress) => void,
  ): Promise<AgentProjectsResult> {
    const vault = await this.fullDevice();
    const remote = this.options.remote();
    const list = await remote.listDevices();
    if (currentDevice(list)?.kind === 'Agent') {
      throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotChangeProjects);
    }
    const device = list.devices.find((each) => each.id === deviceId);
    if (device === undefined) {
      throw new DeviceNotFoundError();
    }
    if (device.kind !== 'Agent') {
      throw new FullDeviceHasNoProjectsError();
    }
    const latest = (keyId: string) => latestKeyOf(keyId, vault.successors);
    const held = new Set((device.projects ?? []).map(latest));
    const remove = [...new Set((change.remove ?? []).map(latest))].filter((keyId) => held.has(keyId));
    const add = [...new Set((change.add ?? []).map(latest))].filter(
      (keyId) => !held.has(keyId) && !remove.includes(keyId),
    );
    if ([...held, ...add].every((keyId) => remove.includes(keyId))) {
      throw new AgentLastProjectError();
    }
    const result: AgentProjectsResult = { deviceId, added: [], removed: [], replacements: [] };
    if (add.length > 0) {
      await remote.addAgentProjects(deviceId, await this.seals(vault, device, add));
      result.added = add;
    }
    for (const [index, keyId] of remove.entries()) {
      try {
        const taken = await remote.takeAgentProject(deviceId, keyId);
        if (!taken.removed) {
          continue;
        }
        result.removed.push(keyId);
        const state = taken.keysDue.vaultKey
          ? 'passphrase-needed'
          : await this.replace(keyId, (step) => {
              onProgress?.({ removal: index + 1, removals: remove.length, keyId, step });
            });
        result.replacements.push({ keyId, state });
      } catch (error) {
        const reason = stoppedBy(error);
        if (reason === null || (result.added.length === 0 && result.removed.length === 0)) {
          throw error;
        }
        result.left = {
          keyIds: remove.slice(index),
          reason,
          ...(error instanceof KeyReplacementHeldError ? { claim: error.claim } : {}),
        };
        break;
      }
    }
    return result;
  }

  /** The key `keyId` replaced (step 4), as UC-59 does: resumed later when it cannot be finished now (AF-01). */
  private async replace(
    keyId: string,
    onStep: (step: KeyReplacementProgress | null) => void,
  ): Promise<AgentProjectReplacement> {
    onStep(null);
    try {
      let outcome = await this.options.replacement.replaceContentKeys([keyId], onStep);
      if (outcome.state === 'replaced' && (await this.stillDue(keyId))) {
        // A replacement interrupted earlier ran first (AF-01): this key's goes now.
        outcome = await this.options.replacement.replaceContentKeys([keyId], onStep);
      }
      switch (outcome.state) {
        case 'replaced':
        case 'none':
          return 'replaced';
        case 'held':
          return 'held';
        case 'passphrase-needed':
          return 'passphrase-needed';
        default:
          return 'deferred';
      }
    } catch (error) {
      if (error instanceof KeyReplacementPausedError || error instanceof RemoteUnavailableError) {
        return 'deferred';
      }
      throw error;
    }
  }

  private async stillDue(keyId: string): Promise<boolean> {
    const due = (await this.options.remote().listDevices()).keysDue;
    return due?.contentKeyIds.includes(keyId) === true;
  }

  private async seals(vault: VaultKeys, device: AccountDevice, keyIds: readonly string[]): Promise<ProjectSeal[]> {
    const seals: ProjectSeal[] = [];
    for (const keyId of keyIds) {
      const key = vault.contentKeys.get(keyId);
      if (key === undefined) {
        throw new ProjectKeyReplacedError();
      }
      seals.push({
        contentKeyId: keyId,
        sealedKey: await sealKey(
          key,
          { kind: 'ContentKey', keyId, contentKeyKind: 'Project' },
          device.encryptionPublicKey,
        ),
      });
    }
    return seals;
  }

  /** The vault's keys of this unlocked full device; AgentDeviceRefusedError on an agent device, VaultLockedError else. */
  private async fullDevice(): Promise<VaultKeys> {
    const storage = await this.options.storage();
    const vault = await new VaultKeyStore(storage).load();
    if (vault !== null) {
      return vault;
    }
    if ((await new AgentKeyStore(storage).load()) !== null) {
      throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotChangeProjects);
    }
    throw new VaultLockedError();
  }
}

/** Why a change stopped midway, keeping what it did: the remote unreachable, or another device replacing the keys. */
function stoppedBy(error: unknown): 'offline' | 'held' | null {
  if (error instanceof KeyReplacementHeldError) {
    return 'held';
  }
  if (
    error instanceof RemoteUnavailableError ||
    (error instanceof MosaicError && error.code === 'remote-unavailable')
  ) {
    return 'offline';
  }
  return null;
}
