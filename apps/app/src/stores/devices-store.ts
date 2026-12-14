import {
  AgentDeviceRefusedError,
  AgentLastProjectError,
  CurrentDeviceRemovalError,
  DeviceNotFoundError,
  KeyReplacementHeldError,
  ProjectKeyReplacedError,
  NotSignedInError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  SessionEndedError,
  TooManyAttemptsError,
  type AccountDevice,
  type AgentProjects,
  type AgentProjectsProgress,
  type AgentProjectsResult,
  type DeviceList,
  type DeviceManagement,
  type KeyReplacementOutcome,
  namedProjects,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** Why the devices could not be listed, or a device not removed, in the terms the screen speaks. */
export type DevicesProblem =
  /** AF-01: the device asking is the one to remove: it signs out instead. */
  | { kind: 'current-device' }
  /** AF-02: the account no longer has that device: removed meanwhile, from another device. */
  | { kind: 'not-found' }
  /** AF-04: an agent device removes no device. */
  | { kind: 'agent-device' }
  /** The device cannot reach the server; managing devices needs it. */
  | { kind: 'offline' }
  /** The device's session has ended, or it holds none. */
  | { kind: 'not-signed-in' }
  | { kind: 'too-many-attempts'; retryAfterSeconds: number }
  /** The server refused or failed for another reason; trying again later may work. */
  | { kind: 'unavailable' }
  | { kind: 'no-server' }
  /** UC-60: another device is replacing the vault's keys; an agent device's projects change once it is done. */
  | { kind: 'keys-being-replaced'; deviceName: string | null }
  /** UC-60: a project's key was replaced meanwhile; nothing changed, and the list is read again. */
  | { kind: 'project-key-replaced' };

/** The projects of the vault, as an agent device's are chosen from and named (UC-60 step 1). */
export interface ProjectChoices {
  projects: readonly { id: string; name: string; contentKeyId: string }[];
  /** Each replaced key with its successor, as this device holds them: a project's older key names it too. */
  successors?: ReadonlyMap<string, string>;
}

/**
 * Changing an agent device's projects (UC-60): the device, the projects chosen (by their current keys), `saving` while
 * the change runs with its "n of m" progress, and `lastProject` when none would be left (AF-01), which offers to remove
 * the device instead.
 */
export interface ProjectsChange {
  device: AccountDevice;
  chosen: string[];
  saving: boolean;
  progress: AgentProjectsProgress | null;
  lastProject: boolean;
}

/** A change of an agent device's projects just made, which the screen says. */
export interface ShownProjectsChange {
  name: string;
  result: AgentProjectsResult;
}

/** A device just removed, and what became of the keys it held (UC-14 step 4), which the screen says. */
export interface ShownRemoval {
  name: string;
  replacement: KeyReplacementOutcome;
}

export type DevicesStatus =
  | { state: 'loading' }
  | { state: 'failed'; problem: DevicesProblem }
  /**
   * Step 1: the list. `confirming` is the device the User asked to remove (step 2), `removing` while the removal runs,
   * `removal` the device just removed (steps 3–4), and `problem` why the last action did nothing.
   */
  | {
      state: 'listed';
      list: DeviceList;
      confirming: AccountDevice | null;
      removing: boolean;
      removal: ShownRemoval | null;
      problem: DevicesProblem | null;
      /** The vault's projects, which name an agent device's (UC-60); null where this device cannot read them. */
      choices: ProjectChoices | null;
      /** The change of an agent device's projects under way (UC-60); null otherwise. */
      changing: ProjectsChange | null;
      /** The change just made (UC-60); null otherwise. */
      projectsChanged: ShownProjectsChange | null;
    };

export interface DevicesState {
  status: DevicesStatus;
  /** Reads the list (step 1). */
  load: () => Promise<void>;
  /** The User chose to remove `device` (step 2): its confirmation, or AF-01 for the device asking. */
  askToRemove: (device: AccountDevice) => void;
  /** The User confirmed: the device is removed (step 3), and the list read again. */
  confirm: () => Promise<void>;
  /** The User changed their mind: nothing is removed. */
  cancel: () => void;
  /** The removal's message is read. */
  dismiss: () => void;
  /** The device signed out, or its session ended: nothing of the account stays on screen. */
  forget: () => void;
  /** UC-60 step 1: the User chose to change the agent device `device`'s projects; its projects are chosen already. */
  changeProjects: (device: AccountDevice) => void;
  /** The project with the key `keyId` is chosen, or no longer chosen. */
  toggleProject: (keyId: string) => void;
  /** Steps 2–4: the projects chosen become the device's; none left offers to remove it instead (AF-01). */
  saveProjects: () => Promise<void>;
  /** AF-01: the User chose to remove the device instead, which asks to confirm as a removal does (UC-14). */
  removeInstead: () => void;
  /** The User closed the change, or declined to remove the device (AF-01): nothing changes. */
  cancelProjects: () => void;
}

export interface DevicesStoreOptions {
  /** Managing the account's devices (UC-14) through the core, on the configured server; null without a server. */
  management: (() => DeviceManagement) | null;
  /** Changing an agent device's projects (UC-60) from this full device; null where it cannot. */
  agentProjects?: (() => AgentProjects) | null;
  /** The vault's projects, to choose and name an agent device's from (UC-60); null where they cannot be read. */
  projectChoices?: (() => Promise<ProjectChoices>) | null;
}

function problemOf(error: unknown): DevicesProblem {
  if (error instanceof CurrentDeviceRemovalError) {
    return { kind: 'current-device' };
  }
  if (error instanceof DeviceNotFoundError) {
    return { kind: 'not-found' };
  }
  if (error instanceof AgentDeviceRefusedError) {
    return { kind: 'agent-device' };
  }
  if (error instanceof KeyReplacementHeldError) {
    return { kind: 'keys-being-replaced', deviceName: error.claim.deviceName };
  }
  if (error instanceof ProjectKeyReplacedError) {
    return { kind: 'project-key-replaced' };
  }
  // The server client says an unreachable server with the network's error as the cause; a 5xx has none.
  if (error instanceof RemoteTimeoutError || (error instanceof RemoteUnavailableError && error.cause !== undefined)) {
    return { kind: 'offline' };
  }
  if (
    error instanceof SessionEndedError ||
    error instanceof RemoteUnauthorizedError ||
    error instanceof NotSignedInError
  ) {
    return { kind: 'not-signed-in' };
  }
  if (error instanceof TooManyAttemptsError) {
    return { kind: 'too-many-attempts', retryAfterSeconds: error.retryAfterSeconds };
  }
  return { kind: 'unavailable' };
}

const LOADING: DevicesStatus = { state: 'loading' };

/**
 * Managing the account's devices on screen (UC-14): the list, the confirmation before removing one, the removal, what
 * became of the keys it held, and why nothing changed.
 */
export function createDevicesStore({
  management,
  agentProjects = null,
  projectChoices = null,
}: DevicesStoreOptions): StoreApi<DevicesState> {
  return createStore<DevicesState>()((set, get) => {
    let busy = false;

    const listedWith = (list: DeviceList, change: Partial<Extract<DevicesStatus, { state: 'listed' }>> = {}) => {
      const shown = current();
      set({
        status: {
          state: 'listed',
          list,
          confirming: null,
          removing: false,
          removal: null,
          problem: null,
          choices: shown?.choices ?? null,
          changing: null,
          projectsChanged: null,
          ...change,
        },
      });
    };

    const choicesNow = async (): Promise<ProjectChoices | null> => {
      try {
        return projectChoices === null ? null : await projectChoices();
      } catch {
        return null;
      }
    };

    const current = () => {
      const { status } = get();
      return status.state === 'listed' ? status : null;
    };

    return {
      status: LOADING,

      async load() {
        if (management === null) {
          set({ status: { state: 'failed', problem: { kind: 'no-server' } } });
          return;
        }
        const shown = current();
        if (shown === null) {
          set({ status: LOADING });
        }
        try {
          const [list, choices] = await Promise.all([management().list(), choicesNow()]);
          listedWith(list, {
            removal: shown?.removal ?? null,
            projectsChanged: shown?.projectsChanged ?? null,
            choices,
          });
        } catch (error) {
          if (shown === null) {
            set({ status: { state: 'failed', problem: problemOf(error) } });
          } else {
            set({ status: { ...shown, problem: problemOf(error) } });
          }
        }
      },

      askToRemove(device) {
        const shown = current();
        if (shown === null || busy) {
          return;
        }
        if (device.current) {
          set({ status: { ...shown, confirming: null, removal: null, problem: { kind: 'current-device' } } });
          return;
        }
        set({ status: { ...shown, confirming: device, removal: null, problem: null } });
      },

      async confirm() {
        const shown = current();
        const device = shown?.confirming ?? null;
        if (shown === null || device === null || busy || management === null) {
          return;
        }
        busy = true;
        set({ status: { ...shown, removing: true } });
        try {
          const removal = await management().remove(device, shown.list);
          const without = { ...shown.list, devices: shown.list.devices.filter((each) => each.id !== device.id) };
          listedWith(without, { removal: { name: device.name, replacement: removal.replacement } });
        } catch (error) {
          const problem = problemOf(error);
          listedWith(shown.list, { problem });
          if (problem.kind !== 'not-found') {
            return;
          }
        } finally {
          busy = false;
        }
        // The list as the server has it now: another device may have been removed, or its keys become due, meanwhile.
        const problem = current()?.problem ?? null;
        await get().load();
        const after = current();
        if (after !== null && problem !== null) {
          set({ status: { ...after, problem } });
        }
      },

      cancel() {
        const shown = current();
        if (shown !== null && !busy) {
          set({ status: { ...shown, confirming: null } });
        }
      },

      dismiss() {
        const shown = current();
        if (shown !== null) {
          set({ status: { ...shown, removal: null, problem: null, projectsChanged: null } });
        }
      },

      forget() {
        set({ status: LOADING });
      },

      changeProjects(device) {
        const shown = current();
        if (shown === null || busy || device.kind !== 'Agent' || agentProjects === null) {
          return;
        }
        const chosen = namedProjects(device.projects ?? [], shown.choices?.projects ?? [], shown.choices?.successors)
          .filter((project) => project.projectId !== null)
          .map((project) => project.keyId);
        set({
          status: {
            ...shown,
            confirming: null,
            removal: null,
            problem: null,
            projectsChanged: null,
            changing: { device, chosen, saving: false, progress: null, lastProject: false },
          },
        });
      },

      toggleProject(keyId) {
        const shown = current();
        const changing = shown?.changing ?? null;
        if (shown === null || changing === null || changing.saving) {
          return;
        }
        const chosen = changing.chosen.includes(keyId)
          ? changing.chosen.filter((each) => each !== keyId)
          : [...changing.chosen, keyId];
        set({ status: { ...shown, changing: { ...changing, chosen } } });
      },

      async saveProjects() {
        const shown = current();
        const changing = shown?.changing ?? null;
        if (shown === null || changing === null || changing.saving || busy || agentProjects === null) {
          return;
        }
        if (changing.chosen.length === 0) {
          // AF-01: an agent device keeps at least one project; removing it instead is offered.
          set({ status: { ...shown, changing: { ...changing, lastProject: true } } });
          return;
        }
        const held = namedProjects(
          changing.device.projects ?? [],
          shown.choices?.projects ?? [],
          shown.choices?.successors,
        ).map((project) => project.keyId);
        const add = changing.chosen.filter((keyId) => !held.includes(keyId));
        const remove = held.filter((keyId) => !changing.chosen.includes(keyId));
        if (add.length === 0 && remove.length === 0) {
          set({ status: { ...shown, changing: null } });
          return;
        }
        busy = true;
        const saving = { ...changing, saving: true, progress: null };
        set({ status: { ...shown, changing: saving } });
        try {
          const result = await agentProjects().change(changing.device.id, { add, remove }, (progress) => {
            const now = current();
            if (now?.changing !== null && now?.changing !== undefined) {
              set({ status: { ...now, changing: { ...now.changing, progress } } });
            }
          });
          listedWith(shown.list, { projectsChanged: { name: changing.device.name, result } });
        } catch (error) {
          const now = current() ?? shown;
          if (error instanceof AgentLastProjectError) {
            set({ status: { ...now, changing: { ...changing, saving: false, progress: null, lastProject: true } } });
          } else {
            set({ status: { ...now, changing: null, problem: problemOf(error) } });
          }
          return;
        } finally {
          busy = false;
        }
        // The list as the remote has it now: the device's projects, and the keys due.
        const changed = current()?.projectsChanged ?? null;
        await get().load();
        const after = current();
        if (after !== null) {
          set({ status: { ...after, projectsChanged: changed } });
        }
      },

      removeInstead() {
        const shown = current();
        const changing = shown?.changing ?? null;
        if (shown === null || changing === null || busy) {
          return;
        }
        set({ status: { ...shown, changing: null } });
        get().askToRemove(changing.device);
      },

      cancelProjects() {
        const shown = current();
        if (shown !== null && !busy) {
          set({ status: { ...shown, changing: null } });
        }
      },
    };
  });
}
