import { anyKeyDue, type KeysDue } from './devices';

/**
 * What became of the keys a removed device held (UC-14 step 4): none was due; they are due and stay so for later
 * (offline, another device at it, or a device that does not replace keys), the remote keeping that they are due; they
 * were replaced (an agent device's, at once); or the vault key is due and waits for the passphrase (UC-59 step 2).
 */
export type KeyReplacementOutcome =
  | { state: 'none' }
  | { state: 'deferred'; keysDue: KeysDue }
  | { state: 'replaced' }
  /** The vault key is due (UC-59 step 2): the User's passphrase is asked for before anything is replaced. */
  | { state: 'passphrase-needed'; keysDue: KeysDue };

/**
 * The key replacement a device removal hands over to (UC-14 step 4, FR-VK-19, FR-VK-20): replacing the vault key and
 * re-encrypting what the removed device could read, which is UC-59's. The removal itself never waits on it: the
 * device is removed first, and the remote records which keys are due, so any full device can replace them later.
 */
export interface KeyReplacement {
  afterRemoval(keysDue: KeysDue): Promise<KeyReplacementOutcome>;
}

/**
 * The replacement of a device that replaces no keys itself (an agent device, FR-VK-19): the keys stay due on the
 * remote for a full device to replace (UC-59), and the app and the CLI say so.
 */
export const deferredKeyReplacement: KeyReplacement = {
  afterRemoval: (keysDue) => Promise.resolve(anyKeyDue(keysDue) ? { state: 'deferred', keysDue } : { state: 'none' }),
};
