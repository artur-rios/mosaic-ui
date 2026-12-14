import {
  FolderUnreachableError,
  AgentDeviceMustBeCliError,
  PairingAlreadyRequestedError,
  PairingCodeInvalidError,
  PairingDeclinedError,
  PairingExpiredError,
  PairingNotFoundError,
  PersonalKeyUnknownError,
  RemoteTimeoutError,
  RemoteUnavailableError,
  SealedKeyUnreadableError,
  TooManyAttemptsError,
  isPairingCode,
  type JoinByPairing,
  type PairingDeviceKind,
  type FolderUnreachableReason,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { DeviceIdentity } from '../platform/device';

/** Why the device did not join, in the terms the screen speaks. */
export type PairDeviceProblem =
  /** The typed text is not a pairing code. */
  | { kind: 'code-invalid' }
  /** AF-02: the code names no pairing; the server never says whether one exists. */
  | { kind: 'not-found' }
  /** AF-01: the pairing expired, or was closed. */
  | { kind: 'expired' }
  /** AF-03: the User declined on the device they pair from. */
  | { kind: 'declined' }
  /** AF-04: another device already asked with this code. */
  | { kind: 'already-requested' }
  /** The pairing is for an agent device, which only the CLI can be. */
  | { kind: 'agent-only-cli' }
  /** The keys this device received did not open, or were not the vault's. */
  | { kind: 'unreadable' }
  | { kind: 'too-many-attempts'; retryAfterSeconds: number }
  /** NFR-14: pairing needs a connection. */
  | { kind: 'offline' }
  /** The folder the vault syncs through cannot be reached (UC-56 AF-03), and why. */
  | { kind: 'folder-unreachable'; reason: FolderUnreachableReason }
  | { kind: 'unavailable' }
  | { kind: 'no-server' };

export type PairDeviceStatus =
  /** Step 3: the code from the other device (AF-05: typed, where there is no camera to scan the QR code). */
  | { state: 'entering'; problem: PairDeviceProblem | null }
  | { state: 'requesting' }
  /** Steps 4–5 happen on the other device: this one waits for the User's answer. */
  /** `fingerprint` is this device's, which the other device shows too: the User approves only when they match. */
  | { state: 'waiting'; deviceKind: PairingDeviceKind; expiresAt: Date; fingerprint: string }
  /** Step 6: the device holds its session and the vault's keys, and goes on to the vault (UC-10 step 6). */
  | { state: 'joined' };

export interface PairDeviceState {
  status: PairDeviceStatus;
  /** Asks to pair with the typed code, then waits for the answer and keeps what the claim hands over. */
  pair: (code: string) => Promise<void>;
  /** Stops waiting, back to the code. */
  cancel: () => void;
}

export interface PairDeviceStoreOptions {
  /** Joining through the core, on the configured server; null without a server. */
  join: (() => JoinByPairing) | null;
  /** This device as the device list names it. */
  device: DeviceIdentity;
  /** Told once the device holds its session: the app shows it signed in. */
  onJoined?: () => void;
}

function problemOf(error: unknown): PairDeviceProblem {
  if (error instanceof PairingCodeInvalidError) {
    return { kind: 'code-invalid' };
  }
  if (error instanceof PairingNotFoundError) {
    return { kind: 'not-found' };
  }
  if (error instanceof PairingExpiredError) {
    return { kind: 'expired' };
  }
  if (error instanceof PairingDeclinedError) {
    return { kind: 'declined' };
  }
  if (error instanceof PairingAlreadyRequestedError) {
    return { kind: 'already-requested' };
  }
  if (error instanceof AgentDeviceMustBeCliError) {
    return { kind: 'agent-only-cli' };
  }
  if (error instanceof SealedKeyUnreadableError || error instanceof PersonalKeyUnknownError) {
    return { kind: 'unreadable' };
  }
  if (error instanceof TooManyAttemptsError) {
    return { kind: 'too-many-attempts', retryAfterSeconds: error.retryAfterSeconds };
  }
  if (error instanceof FolderUnreachableError) {
    return { kind: 'folder-unreachable', reason: error.reason };
  }
  if (error instanceof RemoteTimeoutError || (error instanceof RemoteUnavailableError && error.cause !== undefined)) {
    return { kind: 'offline' };
  }
  return { kind: 'unavailable' };
}

/**
 * Joining the vault from another device (UC-11, the new device's side) on screen: the code typed (step 3, AF-05), the
 * wait while the User decides on the other device, and how it ended. The code is handed to the core and never kept
 * here; the keys never reach the store.
 */
export function createPairDeviceStore({ join, device, onJoined }: PairDeviceStoreOptions): StoreApi<PairDeviceState> {
  return createStore<PairDeviceState>()((set, get) => {
    let waiting: AbortController | null = null;

    return {
      status: { state: 'entering', problem: null },

      async pair(code) {
        if (get().status.state !== 'entering') {
          return;
        }
        if (join === null) {
          set({ status: { state: 'entering', problem: { kind: 'no-server' } } });
          return;
        }
        if (!isPairingCode(code)) {
          set({ status: { state: 'entering', problem: { kind: 'code-invalid' } } });
          return;
        }
        const stop = new AbortController();
        waiting = stop;
        set({ status: { state: 'requesting' } });
        try {
          const joining = join();
          const pending = await joining.request(
            { code },
            { name: device.name, platform: device.platform, client: 'App' },
          );
          if (stop.signal.aborted) {
            return;
          }
          set({
            status: {
              state: 'waiting',
              deviceKind: pending.deviceKind,
              expiresAt: pending.expiresAt,
              fingerprint: pending.fingerprint,
            },
          });
          await joining.complete(pending, stop.signal);
          set({ status: { state: 'joined' } });
          onJoined?.();
        } catch (error) {
          if (!stop.signal.aborted) {
            set({ status: { state: 'entering', problem: problemOf(error) } });
          }
        } finally {
          if (waiting === stop) {
            waiting = null;
          }
        }
      },

      cancel() {
        waiting?.abort();
        waiting = null;
        if (get().status.state !== 'joined') {
          set({ status: { state: 'entering', problem: null } });
        }
      },
    };
  });
}
