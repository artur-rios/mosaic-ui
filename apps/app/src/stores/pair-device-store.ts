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
  parsePairingQr,
  type JoinByPairing,
  type PairingDeviceKind,
  type PairingSecret,
  type FolderUnreachableReason,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { DeviceIdentity } from '../platform/device';
import { QrScanError, type QrPicture, type QrScanner, type QrScanProblem } from '../platform/qr-scanner';

/** Why the device did not join, in the terms the screen speaks. */
export type PairDeviceProblem =
  /** The typed text is not a pairing code. */
  | { kind: 'code-invalid' }
  /** The QR code the camera read is not a pairing's: it is refused, and can be scanned again. */
  | { kind: 'qr-invalid' }
  /** AF-05: the camera read nothing, and why: there is none, it was refused, or it cannot be used here. */
  | { kind: 'camera'; reason: QrScanProblem }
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
  /** Step 3: the other device's QR code is scanned, or its code typed (AF-05: where no camera reads the QR code). */
  | { state: 'entering'; problem: PairDeviceProblem | null }
  /** Step 3: the camera looks for the QR code; `picture` says where it is seen, once the camera is open. */
  | { state: 'scanning'; picture: QrPicture | null }
  | { state: 'requesting' }
  /** Steps 4–5 happen on the other device: this one waits for the User's answer. */
  /** `fingerprint` is this device's, which the other device shows too: the User approves only when they match. */
  | { state: 'waiting'; deviceKind: PairingDeviceKind; expiresAt: Date; fingerprint: string }
  /** Step 6: the device holds its session and the vault's keys, and goes on to the vault (UC-10 step 6). */
  | { state: 'joined' };

export interface PairDeviceState {
  status: PairDeviceStatus;
  /** Whether this platform has a way to scan the QR code; without one only the code is typed. */
  canScan: boolean;
  /** Asks to pair with the typed code, then waits for the answer and keeps what the claim hands over. */
  pair: (code: string) => Promise<void>;
  /**
   * Opens the camera and looks for the other device's QR code; once read, asks to pair with the pairing identifier and
   * the secret it holds, never the code, then goes on as `pair` does. Anything else read is refused.
   */
  scan: () => Promise<void>;
  /** Stops scanning, which closes the camera, or stops waiting: back to the code. */
  cancel: () => void;
}

export interface PairDeviceStoreOptions {
  /** Joining through the core, on the configured server; null without a server. */
  join: (() => JoinByPairing) | null;
  /** Reads a QR code with the device's camera; null or absent where the platform has no scanner. */
  scanner?: QrScanner | null;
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
 * Joining the vault from another device (UC-11, the new device's side) on screen: the other device's QR code scanned
 * or its code typed (step 3, AF-05), the wait while the User decides on the other device, and how it ended. The code,
 * and the secret a QR code holds, are handed to the core and never kept here; the keys never reach the store.
 */
export function createPairDeviceStore({
  join,
  device,
  onJoined,
  scanner = null,
}: PairDeviceStoreOptions): StoreApi<PairDeviceState> {
  return createStore<PairDeviceState>()((set, get) => {
    /** What stops the scan, the request or the wait going on. */
    let waiting: AbortController | null = null;

    /** Asks to pair with what names the pairing, waits for the User's answer on the other device, and joins. */
    async function request(open: () => JoinByPairing, secret: PairingSecret, stop: AbortController): Promise<void> {
      set({ status: { state: 'requesting' } });
      try {
        const joining = open();
        const pending = await joining.request(secret, { name: device.name, platform: device.platform, client: 'App' });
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
      }
    }

    /** Runs `work` as the one thing going on, which `cancel` stops. */
    async function during(work: (stop: AbortController) => Promise<void>): Promise<void> {
      const stop = new AbortController();
      waiting = stop;
      try {
        await work(stop);
      } finally {
        if (waiting === stop) {
          waiting = null;
        }
      }
    }

    return {
      status: { state: 'entering', problem: null },
      canScan: scanner !== null,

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
        await during((stop) => request(join, { code }, stop));
      },

      async scan() {
        if (get().status.state !== 'entering') {
          return;
        }
        if (join === null) {
          set({ status: { state: 'entering', problem: { kind: 'no-server' } } });
          return;
        }
        if (scanner === null) {
          set({ status: { state: 'entering', problem: { kind: 'camera', reason: 'unsupported' } } });
          return;
        }
        await during(async (stop) => {
          set({ status: { state: 'scanning', picture: null } });
          let text: string | null;
          try {
            text = await scanner.read({
              signal: stop.signal,
              onPicture: (picture) => {
                if (!stop.signal.aborted) {
                  set({ status: { state: 'scanning', picture } });
                }
              },
            });
          } catch (error) {
            if (!stop.signal.aborted) {
              const reason = error instanceof QrScanError ? error.problem : 'unavailable';
              set({ status: { state: 'entering', problem: { kind: 'camera', reason } } });
            }
            return;
          }
          // Stopped: `cancel` already went back to the code.
          if (stop.signal.aborted) {
            return;
          }
          if (text === null) {
            set({ status: { state: 'entering', problem: null } });
            return;
          }
          let secret: PairingSecret;
          try {
            secret = parsePairingQr(text);
          } catch {
            set({ status: { state: 'entering', problem: { kind: 'qr-invalid' } } });
            return;
          }
          await request(join, secret, stop);
        });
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
