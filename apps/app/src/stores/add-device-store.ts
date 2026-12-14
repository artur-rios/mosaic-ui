import {
  AgentDeviceRefusedError,
  AgentProjectsRequiredError,
  deviceFingerprint,
  formatPairingCode,
  NotSignedInError,
  PairingExpiredError,
  PairingFinishedError,
  PairingNotFoundError,
  pairingQrText,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  SessionEndedError,
  VaultLockedError,
  VaultNotFoundError,
  type AddDevice,
  type PairableProject,
  type PairingDeviceKind,
  type PairingRequester,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** Why adding a device stopped, in the terms the screen speaks. */
export type AddDeviceProblem =
  /** This device does not hold the vault's keys: it unlocks the vault first. */
  | { kind: 'locked' }
  /** AF-07: an agent device needs at least one project. */
  | { kind: 'projects-required' }
  | { kind: 'offline' }
  | { kind: 'agent-device' }
  | { kind: 'not-signed-in' }
  | { kind: 'no-vault' }
  | { kind: 'unavailable' }
  | { kind: 'no-server' };

/** What the screen shows while the pairing is open: the code, the QR code's text and when they stop working. */
export interface ShownPairing {
  pairingId: string;
  deviceKind: PairingDeviceKind;
  /** The code in two groups of four. */
  code: string;
  qrText: string;
  expiresAt: Date;
}

export type AddDeviceStatus =
  /** Step 1: a full device, or an agent device and its projects. */
  | { state: 'choosing'; projects: PairableProject[]; problem: AddDeviceProblem | null }
  | { state: 'opening' }
  /** Step 2: the QR code and the code, until a device asks. */
  | { state: 'showing'; pairing: ShownPairing }
  /**
   * Step 4: the device that asked, its name and kind, and the fingerprint of the public keys it sent, which the new
   * device shows too: the User approves only when both show the same, so keys swapped on the way are caught.
   */
  | { state: 'deciding'; pairing: ShownPairing; requester: PairingRequester; fingerprint: string }
  /** Step 5: the keys are sealed and sent. */
  | { state: 'approving'; pairing: ShownPairing; requester: PairingRequester; fingerprint: string }
  | { state: 'approved'; requester: PairingRequester; deviceKind: PairingDeviceKind }
  /** AF-03: declined, or closed before a device asked. */
  | { state: 'declined' }
  /** AF-01: the pairing's lifetime ended. */
  | { state: 'expired' }
  | { state: 'failed'; problem: AddDeviceProblem };

export interface AddDeviceState {
  status: AddDeviceStatus;
  /** Step 1: the projects an agent device can be given. */
  start: () => Promise<void>;
  /** Step 2: opens a pairing for a full device, or an agent device and its projects' content keys. */
  open: (deviceKind: PairingDeviceKind, contentKeyIds?: readonly string[]) => Promise<void>;
  /** Asks the remote whether a device asked, and whether the pairing is still open; the screen calls it every few seconds. */
  refresh: () => Promise<void>;
  approve: () => Promise<void>;
  /** Declines the device that asked, or closes the pairing before any did (AF-03). */
  decline: () => Promise<void>;
}

export interface AddDeviceStoreOptions {
  /** Adding a device through the core, on the configured server; null without a server. */
  addDevice: (() => AddDevice) | null;
}

function problemOf(error: unknown): AddDeviceProblem {
  if (error instanceof VaultLockedError) {
    return { kind: 'locked' };
  }
  if (error instanceof AgentProjectsRequiredError) {
    return { kind: 'projects-required' };
  }
  if (error instanceof RemoteTimeoutError || (error instanceof RemoteUnavailableError && error.cause !== undefined)) {
    return { kind: 'offline' };
  }
  if (error instanceof AgentDeviceRefusedError) {
    return { kind: 'agent-device' };
  }
  if (
    error instanceof SessionEndedError ||
    error instanceof RemoteUnauthorizedError ||
    error instanceof NotSignedInError
  ) {
    return { kind: 'not-signed-in' };
  }
  if (error instanceof VaultNotFoundError) {
    return { kind: 'no-vault' };
  }
  return { kind: 'unavailable' };
}

function sameKey(a: Uint8Array | undefined, b: Uint8Array): boolean {
  return a?.length === b.length && a.every((byte, index) => byte === b[index]);
}

/**
 * Adding a device from this one (UC-11, the Other device's side) on screen: the kind and the projects, the QR code and
 * the code while the pairing is open, the device that asked with its name and kind for the User's answer, and how it
 * ended. The keys are sealed in the core; nothing secret is kept here but the code, which the screen shows anyway.
 */
export function createAddDeviceStore({ addDevice }: AddDeviceStoreOptions): StoreApi<AddDeviceState> {
  return createStore<AddDeviceState>()((set, get) => {
    let busy = false;
    const fail = (error: unknown) => {
      if (
        error instanceof PairingExpiredError ||
        error instanceof PairingFinishedError ||
        error instanceof PairingNotFoundError
      ) {
        set({ status: { state: 'expired' } });
      } else {
        set({ status: { state: 'failed', problem: problemOf(error) } });
      }
    };

    return {
      status: { state: 'choosing', projects: [], problem: null },

      async start() {
        if (busy) {
          return;
        }
        if (addDevice === null) {
          set({ status: { state: 'failed', problem: { kind: 'no-server' } } });
          return;
        }
        // Listing the projects can take a moment: a pairing opened meanwhile is not undone when they arrive.
        const before = get().status;
        try {
          const projects = await addDevice().pairableProjects();
          if (get().status === before) {
            set({ status: { state: 'choosing', projects, problem: null } });
          }
        } catch (error) {
          if (get().status === before) {
            set({ status: { state: 'failed', problem: problemOf(error) } });
          }
        }
      },

      async open(deviceKind, contentKeyIds = []) {
        const current = get().status;
        if (busy || current.state !== 'choosing' || addDevice === null) {
          return;
        }
        if (deviceKind === 'Agent' && contentKeyIds.length === 0) {
          set({ status: { ...current, problem: { kind: 'projects-required' } } });
          return;
        }
        busy = true;
        set({ status: { state: 'opening' } });
        try {
          const opened = await addDevice().open(deviceKind, contentKeyIds);
          set({
            status: {
              state: 'showing',
              pairing: {
                pairingId: opened.pairingId,
                deviceKind: opened.deviceKind,
                code: formatPairingCode(opened.code),
                qrText: pairingQrText(opened.pairingId, opened.secret),
                expiresAt: opened.expiresAt,
              },
            },
          });
        } catch (error) {
          const problem = problemOf(error);
          set({
            status:
              problem.kind === 'projects-required'
                ? { state: 'choosing', projects: current.projects, problem }
                : { state: 'failed', problem },
          });
        } finally {
          busy = false;
        }
      },

      async refresh() {
        const current = get().status;
        if (busy || current.state !== 'showing' || addDevice === null) {
          return;
        }
        try {
          const state = await addDevice().read(current.pairing.pairingId);
          if (get().status !== current) {
            return;
          }
          if (state.status === 'Requested' && state.requester !== null) {
            const fingerprint = await deviceFingerprint(
              state.requester.encryptionPublicKey,
              state.requester.signingPublicKey,
            );
            if (get().status !== current) {
              return;
            }
            set({ status: { state: 'deciding', pairing: current.pairing, requester: state.requester, fingerprint } });
          } else if (state.status === 'Expired' || state.status === 'Declined') {
            set({ status: { state: state.status === 'Expired' ? 'expired' : 'declined' } });
          }
        } catch (error) {
          // A refresh that cannot reach the remote is tried again at the next one; anything else ends the pairing here.
          if (!(error instanceof RemoteUnavailableError || error instanceof RemoteTimeoutError)) {
            fail(error);
          }
        }
      },

      async approve() {
        const current = get().status;
        if (busy || current.state !== 'deciding' || addDevice === null) {
          return;
        }
        busy = true;
        set({
          status: {
            state: 'approving',
            pairing: current.pairing,
            requester: current.requester,
            fingerprint: current.fingerprint,
          },
        });
        try {
          const adding = addDevice();
          const state = await adding.read(current.pairing.pairingId);
          // The keys are sealed to the device the User saw and approved, and to no other.
          if (!sameKey(state.requester?.encryptionPublicKey, current.requester.encryptionPublicKey)) {
            throw new PairingFinishedError();
          }
          await adding.approve(state);
          set({ status: { state: 'approved', requester: current.requester, deviceKind: current.pairing.deviceKind } });
        } catch (error) {
          fail(error);
        } finally {
          busy = false;
        }
      },

      async decline() {
        const current = get().status;
        if (busy || (current.state !== 'showing' && current.state !== 'deciding') || addDevice === null) {
          return;
        }
        busy = true;
        try {
          await addDevice().decline(current.pairing.pairingId);
          set({ status: { state: 'declined' } });
        } catch (error) {
          fail(error);
        } finally {
          busy = false;
        }
      },
    };
  });
}
