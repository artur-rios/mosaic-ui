import {
  AgentDeviceRefusedError,
  CurrentDeviceRemovalError,
  DeviceNotFoundError,
  NotSignedInError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  SessionEndedError,
  TooManyAttemptsError,
  type AccountDevice,
  type DeviceList,
  type DeviceManagement,
  type KeyReplacementOutcome,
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
  | { kind: 'no-server' };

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
}

export interface DevicesStoreOptions {
  /** Managing the account's devices (UC-14) through the core, on the configured server; null without a server. */
  management: (() => DeviceManagement) | null;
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
export function createDevicesStore({ management }: DevicesStoreOptions): StoreApi<DevicesState> {
  return createStore<DevicesState>()((set, get) => {
    let busy = false;

    const listedWith = (list: DeviceList, change: Partial<Extract<DevicesStatus, { state: 'listed' }>> = {}) => {
      set({
        status: { state: 'listed', list, confirming: null, removing: false, removal: null, problem: null, ...change },
      });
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
          const list = await management().list();
          listedWith(list, { removal: shown?.removal ?? null });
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
          set({ status: { ...shown, removal: null, problem: null } });
        }
      },

      forget() {
        set({ status: LOADING });
      },
    };
  });
}
